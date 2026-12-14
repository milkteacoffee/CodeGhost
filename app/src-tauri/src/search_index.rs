use std::path::Path;
use tantivy::{collector::{Count, TopDocs}, directory::MmapDirectory,
    query::{BooleanQuery, BoostQuery, Occur, Query, RegexQuery},
    schema::{Field, IndexRecordOption, Schema, TextFieldIndexing, TextOptions, Value, STORED, STRING},
    tokenizer::{LowerCaser, SimpleTokenizer, TextAnalyzer}, Index, IndexReader, IndexWriter,
    ReloadPolicy, TantivyDocument, Term};

pub struct SearchIndex {
    index: Index,
    reader: IndexReader,
    writer: Option<IndexWriter>,
    path: Field,
    weighted: [(Field, f32); 4],
}

pub struct SearchDocument<'source> {
    pub path: &'source str,
    pub symbols: &'source str,
    pub comments: &'source str,
    pub body: &'source str,
}

pub struct SearchMatches { pub total: usize, pub items: Vec<(f32, String)> }

fn error(error: impl std::fmt::Display) -> String { format!("本地BM25索引失败：{error}") }

impl SearchIndex {
    pub fn open(directory: &Path) -> Result<Self, String> {
        Self::build(Some(directory))
    }

    pub fn in_memory() -> Result<Self, String> {
        Self::build(None)
    }

    fn build(directory: Option<&Path>) -> Result<Self, String> {
        let mut schema = Schema::builder();
        let path = schema.add_text_field("path", STRING | STORED);
        let options = TextOptions::default().set_indexing_options(TextFieldIndexing::default()
            .set_tokenizer("code_terms").set_index_option(IndexRecordOption::WithFreqs));
        let weighted = [("symbols", 4.0), ("path_words", 2.5), ("comments", 1.5), ("body", 1.0)]
            .map(|(name, boost)| (schema.add_text_field(name, options.clone()), boost));
        let schema = schema.build();
        let index = match directory {
            Some(directory) => Index::open_or_create(MmapDirectory::open(directory).map_err(error)?, schema).map_err(error)?,
            None => Index::create_in_ram(schema),
        };
        index.tokenizers().register("code_terms", TextAnalyzer::builder(SimpleTokenizer::default()).filter(LowerCaser).build());
        let reader = index.reader_builder().reload_policy(ReloadPolicy::Manual).try_into().map_err(error)?;
        Ok(Self { index, reader, writer: None, path, weighted })
    }

    pub fn disk_revision(&self) -> Result<u64, String> { Ok(self.index.load_metas().map_err(error)?.opstamp) }

    fn writer(&mut self) -> Result<&mut IndexWriter, String> {
        if self.writer.is_none() {
            self.writer = Some(self.index.writer_with_num_threads(1, 20_000_000).map_err(error)?);
        }
        Ok(self.writer.as_mut().unwrap())
    }

    pub fn reset(&mut self) -> Result<(), String> {
        self.writer()?.delete_all_documents().map_err(error)?;
        Ok(())
    }

    pub fn remove(&mut self, path: &str) -> Result<(), String> {
        let term = Term::from_field_text(self.path, path);
        self.writer()?.delete_term(term);
        Ok(())
    }

    pub fn put(&mut self, document: SearchDocument<'_>) -> Result<usize, String> {
        let mut value = TantivyDocument::default();
        value.add_text(self.path, document.path);
        let mut omitted = 0;
        for ((field, _), content) in self.weighted.iter().zip([document.symbols, document.path, document.comments, document.body]) {
            let terms = crate::search_terms::tokenize(content);
            omitted += terms.omitted;
            value.add_text(*field, terms.words.join(" "));
        }
        self.remove(document.path)?;
        self.writer()?.add_document(value).map_err(error)?;
        Ok(omitted)
    }

    pub fn commit(&mut self) -> Result<u64, String> {
        let revision = match self.writer.as_mut() { Some(writer) => writer.commit().map_err(error)?, None => self.disk_revision()? };
        self.reader.reload().map_err(error)?;
        Ok(revision)
    }

    pub fn release_writer(&mut self) -> Result<(), String> {
        if let Some(writer) = self.writer.take() { writer.wait_merging_threads().map_err(error)?; }
        Ok(())
    }

    fn query(&self, words: &[String], prefix: &str) -> Result<BooleanQuery, String> {
        let fields: Vec<(Occur, Box<dyn Query>)> = self.weighted.iter().map(|(field, boost)| {
            let query = BooleanQuery::new_multiterms_query(words.iter().map(|word| Term::from_field_text(*field, word)).collect());
            (Occur::Should, Box::new(BoostQuery::new(Box::new(query), *boost)) as Box<dyn Query>)
        }).collect();
        let words = BooleanQuery::new(fields);
        if prefix.is_empty() { return Ok(words); }
        let filter = RegexQuery::from_pattern(&format!("{}(/.*)?", regex::escape(prefix)), self.path).map_err(error)?;
        Ok(BooleanQuery::new(vec![(Occur::Must, Box::new(words)), (Occur::Must, Box::new(filter))]))
    }

    pub fn search(&self, query: &str, prefix: &str, limit: usize) -> Result<SearchMatches, String> {
        if query.trim().is_empty() || query.chars().count() > 512 { return Err("检索词必须为1–512字符".into()); }
        let mut terms = crate::search_terms::tokenize(query);
        if terms.omitted > 0 { return Err("单个检索词不能超过256字符".into()); }
        terms.words.sort();
        terms.words.dedup();
        if terms.words.is_empty() { return Err("检索词需要包含文字或数字".into()); }
        let query = self.query(&terms.words, prefix)?;
        let searcher = self.reader.searcher();
        let (total, documents) = searcher.search(&query, &(Count, TopDocs::with_limit(limit.clamp(1, 30)))).map_err(error)?;
        let mut items = Vec::new();
        for (score, address) in documents {
            let document: TantivyDocument = searcher.doc(address).map_err(error)?;
            let path = document.get_first(self.path).and_then(|value| value.as_str()).ok_or("索引文件路径缺失")?;
            items.push((score, path.to_string()));
        }
        Ok(SearchMatches { total, items })
    }
}
