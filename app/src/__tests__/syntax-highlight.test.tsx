import './ssr-css-loader';
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fileSyntaxLanguage, resolveSyntaxLanguage, syntaxLanguageLabel } from '../api/syntaxLanguage';
import { highlightSyntax, MAX_SYNTAX_CHARACTERS } from '../api/syntaxHighlight';
import HighlightedCode from '../components/HighlightedCode';
import { SyntaxFileContent } from '../components/SyntaxFileContent';
import highlighter from 'highlight.js/lib/core';

const java = 'package demo;\nimport java.util.List;\n/** 多行说明\n * TODO: 这是注释\n */\n@RestController\n@RequestMapping("/demo")\npublic class SampleController {\n  private String title = "中文 <安全>";\n  public int count(int n) { return n + 42; }\n}\n';
const decode = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&');
const mapper = (body: string) => `<mapper namespace="sample.UserMapper">\n${body}\n</mapper>`;
const query = (body: string) => mapper(`<select id="find">${body}</select>`);
const mixed = (text: string) => {
  const result = highlightSyntax(text, 'xml'); assert(result.html); assert.equal(decode(result.html), text);
  assert.match(result.html, /cg-mybatis-sql/); return result.html;
};
const plainXml = (text: string, language = 'xml') => {
  const result = highlightSyntax(text, language); assert(result.html); assert.equal(decode(result.html), text);
  assert.doesNotMatch(result.html, /cg-mybatis-(?:sql|placeholder)/); return result.html;
};

test('文件后缀、特殊名称和显式语言别名使用同一白名单，拒绝伪后缀/原型键', () => {
  const inputs: Record<string, string> = { 'src/Sample.JAVA': 'java', 'a.d.ts': 'typescript', 'a.jsx': 'javascript', 'a.py': 'python',
    'a.cs': 'csharp', 'a.hpp': 'cpp', 'a.yml': 'yaml', 'application-dev.properties': 'properties', 'Cargo.toml': 'ini', 'a.ps1': 'powershell', 'a.vue': 'xml',
    'a.rs': 'rust', 'a.md': 'markdown', 'Dockerfile.dev': 'dockerfile', Makefile: 'makefile', '.editorconfig': 'ini',
    'init.BAT': 'dos', 'setup.cmd': 'dos', 'run.sh': 'bash', 'run.zsh': 'bash' };
  for (const [file, language] of Object.entries(inputs)) assert.equal(fileSyntaxLanguage(file), language);
  for (const file of ['', 'a.java.exe', 'no-extension', 'constructor', '__proto__']) assert.equal(fileSyntaxLanguage(file), undefined);
  for (const name of ['__proto__', 'constructor', 'toString', 'unknown']) assert.equal(resolveSyntaxLanguage(name), undefined);
  assert.equal(resolveSyntaxLanguage(' C++ '), 'cpp'); assert.equal(resolveSyntaxLanguage('JAVA'), 'java');
  assert.equal(syntaxLanguageLabel('java'), 'Java'); assert.equal(syntaxLanguageLabel('unknown'), '纯文本'); assert.equal(syntaxLanguageLabel(), '纯文本');
});

test('Java注解、关键字、类型、字符串、数字、多行注释和符号均保留词法作用域', () => {
  const result = highlightSyntax(java, 'java'); assert.equal(result.language, 'java'); assert(result.html);
  for (const token of ['hljs-keyword', 'hljs-meta', 'hljs-string', 'hljs-number', 'hljs-comment', 'cg-syntax-punctuation', 'cg-syntax-operator']) assert(result.html.includes(token), token);
  assert.equal(decode(result.html), java);
  const comment = result.html.match(/<span class="hljs-comment">[\s\S]*?<\/span>/)?.[0];
  assert(comment?.includes('多行说明')); assert(!comment?.includes('cg-syntax'));
  const string = highlightSyntax('String value = "a+b;{}";', 'java').html!;
  assert(string.includes('<span class="hljs-string">&quot;a+b;{}&quot;</span>'));
});

test('28种注册语言能够显式着色，配置、标记、脚本与代码均不依赖自动猜测', () => {
  const cases: Record<string, string> = {
    javascript: 'export const count = 42;', typescript: 'interface User { name: string }', java, kotlin: 'val count: Int = 42',
    csharp: 'public class User { public string Name; }', cpp: '#include <vector>\nint main() { return 1; }', python: '@decorate\ndef run():\n  return "yes"',
    rust: 'fn main() { let value = 42; }', go: 'package main\nfunc main() { println("ok") }', php: '<?php echo "ok";', ruby: 'def run\n  puts "ok"\nend',
    swift: 'let count: Int = 42', dart: 'void main() { print("ok"); }', json: '{"name": "demo", "count": 42}', yaml: 'name: demo\ncount: 42',
    ini: '[app]\nname = "demo"', properties: 'spring.application.name=demo\nserver.port=8080', css: '.app { color: red; }', scss: '$color: red;\n.app { color: $color; }', xml: '<main id="app">hello</main>',
    markdown: '# Title\n**bold** and `code`', sql: 'SELECT id FROM users WHERE id = 42;', bash: '#!/bin/bash\necho "$HOME"',
    powershell: 'Write-Output "ok"', dos: '@echo off\nrem keep\nset name="hello"\necho %name%', dockerfile: 'FROM node:22\nWORKDIR /app', diff: '@@ -1 +1 @@\n-old\n+new', makefile: 'all:\n\techo "ok"',
  };
  assert.equal(Object.keys(cases).length, 28);
  for (const [language, text] of Object.entries(cases)) { const value = highlightSyntax(text, language); assert(value.html?.includes('<span'), language); assert.equal(decode(value.html!), text, language); }
});

test('无后缀启动器使用首行解释器声明，普通文本与伪后缀不猜测', () => {
  for (const [path, text, language] of [['init', '#!/bin/bash\necho hello', 'bash'], ['gii', '#!/usr/bin/env php\n<?php echo "ok";', 'php'],
    ['run', '#!/usr/bin/python3\nprint(42)', 'python'], ['setup', '\uFEFF#!/usr/bin/env node\nconsole.log(42)', 'javascript']]) {
    assert.equal(fileSyntaxLanguage(path, text), language);
    assert.match(highlightSyntax(text, language).html!, /hljs-/);
  }
  assert.equal(fileSyntaxLanguage('init', 'launch this program'), undefined);
  assert.equal(fileSyntaxLanguage('script.bin', '#!/bin/bash'), undefined);
  const batch = highlightSyntax('@echo off\nrem comment\nset name="hello"\necho %name%', 'bat').html!;
  for (const token of ['hljs-built_in', 'hljs-comment', 'hljs-string', 'hljs-variable']) assert(batch.includes(token), token);
});

test('Spring properties 使用独立 grammar，保留转义键、续行、占位配置和注释', () => {
  const text = '# Spring 配置\r\n! 配置说明\r\nspring.application.name=sample\r\nserver.port: 8080\r\nspring.datasource.url=jdbc:h2:mem:test\r\nmessage=中文 <安全> ${APP_NAME:sample}\r\nescaped\\ key\\:name=value\\\n  continued\\u4F60\n';
  const language = fileSyntaxLanguage('config/application-prod.properties')!;
  assert.equal(language, 'properties'); assert.equal(syntaxLanguageLabel(language), 'Properties');
  const html = highlightSyntax(text, language).html!; assert.equal(decode(html), text);
  for (const token of ['hljs-comment', 'hljs-attr', 'hljs-string']) assert(html.includes(token), token);
  assert.match(html, /hljs-attr">spring.application.name/); assert.doesNotMatch(html, /cg-mybatis/);
});

test('pom 和普通 XML 保留标签名作用域，不将 select 或 SQL 字样误判为 Mapper', () => {
  const pom = '<?xml version="1.0"?>\n<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion><properties><java.version>21</java.version></properties><description>SELECT id FROM users</description></project>\n';
  assert.match(plainXml(pom), /hljs-name">project/);
  for (const text of ['<select id="find"><option>SELECT id FROM users</option></select>', '<select id="find">SELECT id FROM users</select>',
    '<project><mapper namespace="sample.Mapper"><select id="x">SELECT 1</select></mapper></project>', '<mapper><select id="x">SELECT 1</select></mapper>',
    '<mapper namespace="sample.Mapper"><select>SELECT 1</select></mapper>']) plainXml(text);
  plainXml(query('SELECT id FROM users'), 'html'); plainXml(query('SELECT id FROM users'), 'vue');
  assert.equal(highlightSyntax(query('SELECT id FROM users'), '').html, undefined);
});

test('完整 Mapper 的语句、动态标签、CDATA、实体和占位符混合着色且原文逐字一致', () => {
  const text = '<?xml version="1.0"?>\n<!DOCTYPE mapper PUBLIC "-//mybatis.org//DTD Mapper 3.0//EN" "https://mybatis.org/dtd/mybatis-3-mapper.dtd">\n' + mapper(`  <resultMap id="user" type="sample.User"><id column="id" property="id"/></resultMap>
  <sql id="columns">id, name</sql>
  <select id="find" resultMap="user">
    SELECT <include refid="columns"/> FROM users
    <where>
      <if test="name != null and name != 'select'">AND name = #{name,jdbcType=VARCHAR}</if>
      <choose><when test="age &gt; 0">AND age &lt; #{age}</when><otherwise>AND age &gt;= 0</otherwise></choose>
      <foreach collection="ids" item="id" open="(" separator="," close=")">#{id}</foreach>
    </where>
    <![CDATA[AND age < 42 AND score <= 100 AND state <> 'deleted' AND name = #{name}]]>
    ORDER BY ${'${column}'}
    <!-- SELECT FROM #{ignored} -->
  </select>
  <insert id="add">INSERT INTO users (name) VALUES (#{name})<selectKey keyProperty="id" resultType="int">SELECT 1</selectKey></insert>
  <update id="save">UPDATE users <set><if test="name != null">name = #{name},</if></set> WHERE id = #{id}</update>
  <delete id="remove">DELETE FROM users WHERE id = #{id}</delete>
`);
  const html = mixed(text);
  for (const word of ['SELECT', 'FROM', 'WHERE', 'UPDATE', 'INSERT', 'DELETE']) assert.match(html, new RegExp(`hljs-keyword">${word}\\b`));
  for (const tag of ['select', 'sql', 'include', 'if', 'choose', 'foreach', 'selectKey']) assert.match(html, new RegExp(`hljs-name">${tag}<`));
  assert.match(html, /cg-mybatis-placeholder">#\{name,jdbcType=VARCHAR\}/);
  assert.match(html, /cg-mybatis-placeholder">\$\{column\}/);
  assert.match(html, /hljs-symbol">&amp;lt;/); assert.match(html, /hljs-meta">&lt;!\[CDATA\[/);
  assert.match(html, /hljs-comment">&lt;!-- SELECT FROM #\{ignored\} --&gt;<\/span>/);
  assert.match(html, /hljs-string">&quot;name != null and name != &#x27;select&#x27;&quot;<\/span>/);
});

test('SQL 字符串、注释、引用标识符和 OGNL/属性内的伪标签或占位符不越界', () => {
  const body = `SELECT 'SELECT <if test="fake">#{fake}</if> \\'' AS text,
    "WHERE #{quoted}", [FROM], \`SELECT\`, $body$DELETE #{dollar}$body$
    FROM users /* <if>SELECT #{comment}</if> */
    -- SELECT #{line} <where>\n    WHERE name = #{user['}'],jdbcType=VARCHAR} AND id = ${'${orderBy}'}
    <bind name="pattern" value="'%' + name + '%'"/>
    <if test="name != null and name != '#{notSql}' and age &lt; 9">AND age &lt; 9</if>`;
  const html = mixed(query(body));
  assert.match(html, /hljs-string">&#x27;SELECT &lt;if test=&quot;fake&quot;&gt;#\{fake\}&lt;\/if&gt; \\&#x27;&#x27;<\/span>/);
  assert.match(html, /hljs-comment">\/\* &lt;if&gt;SELECT #\{comment\}&lt;\/if&gt; \*\/<\/span>/);
  assert.match(html, /hljs-comment">-- SELECT #\{line\} &lt;where&gt;<\/span>/);
  assert.match(html, /hljs-variable">&quot;WHERE #\{quoted\}&quot;<\/span>/);
  assert.match(html, /hljs-string">\$body\$DELETE #\{dollar\}\$body\$<\/span>/);
  assert.match(html, /cg-mybatis-placeholder">#\{user\[&#x27;}&#x27;\],jdbcType=VARCHAR\}<\/span>/);
  assert.equal((html.match(/cg-mybatis-placeholder/g) ?? []).length, 2);
  assert.match(html, /hljs-string">&quot;name != null and name != &#x27;#\{notSql\}&#x27; and age <span class="hljs-symbol">&amp;lt;<\/span> 9&quot;<\/span>/);
});

test('SQL 中内建/数字 XML 实体参与词法边界但输出从不解码或展开', () => {
  for (const quote of ['&apos;', '&#39;', '&#x27;']) {
    const html = mixed(query(`SELECT ${quote}WHERE #{inside} <if>literal</if>${quote} FROM users WHERE id = #{id} AND age &lt;= 42`));
    assert.equal((html.match(/cg-mybatis-placeholder/g) ?? []).length, 1);
    assert.equal((html.match(/hljs-name">if</g) ?? []).length, 0);
  }
  const html = mixed(query('SELECT &quot;WHERE #{quoted}&quot; FROM users &#45;&#45; #{comment} <if>\n WHERE id = #{id}'));
  assert.equal((html.match(/cg-mybatis-placeholder/g) ?? []).length, 1);
  assert.match(html, /hljs-comment">&amp;#45;&amp;#45; #\{comment\} &lt;if&gt;<\/span>/);
});

test('SQL 原始小于比较符与 CDATA 注释保留，不执行动态表达式或 include', () => {
  const html = mixed(query(`SELECT id FROM users WHERE age < 18 AND score <= 42 AND state <> 'x'
    <![CDATA[-- #{comment} <if>\n AND amount < #{amount} /* ${'${ignored}'} */]]>
    <include refid="outside"><property name="column" value="${'${neverExpanded}'}"/></include>`));
  assert.match(html, /hljs-operator">&lt;/); assert.match(html, /cg-mybatis-placeholder">#\{amount\}/);
  assert.equal((html.match(/cg-mybatis-placeholder/g) ?? []).length, 1);
  assert.match(html, /hljs-string">&quot;\$\{neverExpanded\}&quot;<\/span>/);
  const emptyCdata = mixed(query('SELECT 1<![CDATA[]]><![CDATA[]]> WHERE name = &apos;#{literal}&apos; AND id = #{id}'));
  assert.equal((emptyCdata.match(/cg-mybatis-placeholder/g) ?? []).length, 1, '空 CDATA 的开关边界不能合并而泄漏实体字符串作用域');
});

test('SQL 注释、字符串及分隔符跨 CDATA/XML 分片时保守回退且 exact 保真', () => {
  const bodies = [
    'SELECT <![CDATA[/* comment]]> #{hidden} */ WHERE id = #{id}',
    'SELECT <![CDATA[-- comment]]> #{hidden}\n WHERE id = #{id}',
    'SELECT /* comment <![CDATA[#{hidden}]]> */ WHERE id = #{id}',
    'SELECT -- comment <![CDATA[#{hidden}]]>\n WHERE id = #{id}',
    "SELECT <![CDATA['value]]> #{hidden}' WHERE id = #{id}",
    "SELECT 'value<![CDATA[#{hidden}]]>' WHERE id = #{id}",
    'SELECT <![CDATA["column]]> #{hidden}" FROM users WHERE id = #{id}',
    'SELECT &apos;value<![CDATA[#{hidden}]]>&apos; WHERE id = #{id}',
    'SELECT <![CDATA[$body$value]]> #{hidden}$body$ WHERE id = #{id}',
    'SELECT /<![CDATA[* comment #{hidden} */]]> WHERE id = #{id}',
    'SELECT -<![CDATA[- comment #{hidden}\n]]> WHERE id = #{id}',
    'SELECT #<![CDATA[{hidden}]]> WHERE id = #{id}',
    'SELECT <![CDATA[#{value]]> } WHERE id = #{id}',
    'SELECT <![CDATA[-- comment]]><!-- XML comment --> #{hidden}\n WHERE id = #{id}',
  ];
  for (const body of bodies) {
    const text = query(body), html = plainXml(text);
    assert.equal(decode(renderToStaticMarkup(<HighlightedCode text={text} language="xml" />)), text);
    assert.doesNotMatch(html, /cg-mybatis-placeholder/);
  }
  const independent = mixed(query("SELECT <![CDATA['complete']]>, <![CDATA[/* complete */]]> id WHERE id = #{id}"));
  assert.equal((independent.match(/cg-mybatis-placeholder/g) ?? []).length, 1);
});

test('同一行 SQL 行注释在真实结构闭合前结束，伪动态标签与占位符仍留在注释作用域', () => {
  for (const text of [
    '<mapper namespace="x"><select id="x">SELECT 1 -- comment</select></mapper>',
    '<mapper namespace="x"><select id="x">SELECT 1 -- <if test="fake">#{hidden}</if> </where> ${hidden}</select></mapper>',
    '<mapper namespace="x"><select id="x">SELECT 1 <where>id = #{id} -- <if>#{hidden}</if></where></select></mapper>',
    '<mapper namespace="x"><select id="x">SELECT 1 &#45;&#45; #{hidden}</select><update id="save">UPDATE t SET id = #{id}</update></mapper>',
    '<mapper namespace="x"><select id="x">SELECT <![CDATA[1 -- comment]]></select></mapper>',
  ]) {
    const html = mixed(text);
    assert.match(html, /hljs-keyword">SELECT<\/span>/);
    assert.match(html, /hljs-name">select<\/span>/);
    assert.equal((html.match(/hljs-name">if<\/span>/g) ?? []).length, 0, '注释内伪动态标签不能入 XML 栈');
    assert.doesNotMatch(html, /cg-mybatis-placeholder">(?:#|\$)\{hidden\}/);
    assert.equal(decode(renderToStaticMarkup(<HighlightedCode text={text} language="xml" />)), text);
  }
  const fakeClosing = mixed(query("SELECT '</select>' AS value /* </select> #{hidden} */ FROM t WHERE id = #{id}"));
  assert.equal((fakeClosing.match(/cg-mybatis-placeholder/g) ?? []).length, 1, '字符串/块注释内伪语句闭合仍不可改变结构');
  const line = mixed(query('SELECT 1 -- comment\n WHERE id = #{id}'));
  assert.equal((line.match(/cg-mybatis-placeholder/g) ?? []).length, 1);
});

test('跨页/不完整/不匹配 Mapper、伪装注释和属性仅按 XML 着色，不猜测 SQL', () => {
  const complete = query('SELECT id FROM users');
  for (const text of [complete.slice(0, -9), complete.slice(20), '<mapper namespace="x"><select id="x">SELECT 1',
    '<mapper namespace="x"><select id="x">SELECT 1</update></mapper>', '<mapper namespace="x"><select id="x">SELECT 1<if test="x"></select></mapper>',
    '<mapper namespace="x"><select id="x">SELECT 1</select></mapper><extra/>', '<!-- ' + complete + ' -->',
    '<project description="&lt;mapper namespace=\'x\'&gt;"/>', '<mapper namespace="x"><select id="x">SELECT 1</select><if test="x"/></mapper>',
    query('SELECT \'not closed'), query('SELECT 1 /* not closed'), '<mapper namespace="x"><select id="x">SELECT 1<![CDATA[ incomplete</select></mapper>']) plainXml(text);
});

test('恶意 DTD/entities 只保留转义原文，实体声明内的伪 Mapper 不进入 SQL', () => {
  const doctype = '<!DOCTYPE mapper [<!ENTITY remote SYSTEM "https://example.invalid/never-fetch"><!ENTITY local SYSTEM "file:///never-read"><!ENTITY forged "<mapper namespace=\'fake\'><select id=\'x\'>SELECT 1</select></mapper>">]>';
  const text = doctype + query('SELECT &remote;, &local;, &forged; FROM users WHERE id = #{id}');
  const html = mixed(text); assert(!/<(?:!DOCTYPE|!ENTITY|mapper|select)\b/.test(html));
  assert.match(html, /&amp;remote;/); assert.match(html, /https:\/\/example.invalid\/never-fetch/);
  assert.equal((html.match(/hljs-keyword">SELECT</g) ?? []).length, 1);
  plainXml('<!DOCTYPE project [<!ENTITY forged "' + query('SELECT 1').replace(/"/g, "'") + '">]><project>&forged;</project>');
});

test('MyBatis 与 properties 同样受 32K 限制，共用 HighlightedCode 且降级保留全文', () => {
  for (const language of ['xml', 'properties']) {
    const text = (language === 'xml' ? query('SELECT id FROM users') : 'spring.application.name=sample\n') + ' '.repeat(MAX_SYNTAX_CHARACTERS);
    const result = highlightSyntax(text, language); assert.equal(result.html, undefined); assert.match(result.reason!, /完整/);
    const rendered = renderToStaticMarkup(<HighlightedCode text={text} language={language} />);
    assert.equal(decode(rendered), text); assert.match(rendered, /data-highlight-state="plain"/);
  }
  const text = query('SELECT id FROM users WHERE id = #{id}');
  const rendered = renderToStaticMarkup(<HighlightedCode text={text} language="xml" />);
  assert.match(rendered, /cg-mybatis-sql/); assert.equal(decode(rendered), text);
});

test('危险HTML、实体、Unicode与换行只作为文本显示，不能注入标签或事件', () => {
  for (const language of ['java', 'xml', 'javascript', 'markdown']) {
    const text = '<img src=x onerror="alert(1)">\r\n<script>bad()</script>\n中文🙂 & < > " \' ;';
    const value = highlightSyntax(text, language); assert(value.html); assert.equal(decode(value.html), text);
    assert(!/<(?:img|script)\b/i.test(value.html));
  }
});

test('长度边界、未知语言和空文件可读；回退内容不被截断', () => {
  const exact = '// ' + 'a'.repeat(MAX_SYNTAX_CHARACTERS - 3);
  assert(highlightSyntax(exact, 'java').html);
  assert.equal(highlightSyntax(exact + 'x', 'java').html, undefined);
  assert.match(highlightSyntax(exact + 'x', 'java').reason!, /完整/);
  assert.equal(highlightSyntax('value', 'unknown').html, undefined);
  assert.equal(highlightSyntax('', 'java').html, '');
  const html = renderToStaticMarkup(<HighlightedCode language="unknown" text="<script>safe</script>" />);
  assert(!html.includes('<script>')); assert(html.includes('&lt;script&gt;'));
  assert(renderToStaticMarkup(<SyntaxFileContent text="" path="file.unknown" />).includes('cg-code-gutter'));
  const rendered = renderToStaticMarkup(<HighlightedCode text={java} language="java" />); assert(rendered.includes('data-language="java"'));
});

test('syntax runner 在任何 mkdir 前拒绝根外/证据根本身与非空输出，不覆盖旧目录', () => {
  const repository = fileURLToPath(new URL('../../../', import.meta.url));
  const runner = fileURLToPath(new URL('../../scripts/syntax-preview-browser.test.mjs', import.meta.url));
  const evidenceRoot = path.join(repository, '.dgb-local/java-timeline-20261208');
  const deniedParent = path.join(repository, `app/.dgb-local/syntax-denied-${process.pid}`);
  const sibling = evidenceRoot + `-denied-${process.pid}`;
  assert.equal(existsSync(deniedParent), false); assert.equal(existsSync(sibling), false);
  for (const out of [path.join(deniedParent, 'fixture'), path.join(sibling, 'fixture'), evidenceRoot]) {
    const result = spawnSync(process.execPath, [runner, '--out', out, '--build-only'], { cwd: repository, encoding: 'utf8', timeout: 15000 });
    assert.notEqual(result.status, 0); assert.match(result.stderr, /输出必须是本轮独立子目录/);
  }
  assert.equal(existsSync(deniedParent), false); assert.equal(existsSync(sibling), false);
  const source = readFileSync(runner, 'utf8');
  assert(source.indexOf('path.relative(evidenceRoot, out)') < source.indexOf('await mkdir('), '根约束必须在所有 mkdir 前');
  const nonemptyOut = path.join(evidenceRoot, 'syntax', `runner-reject-${process.pid}-${Date.now()}`);
  mkdirSync(nonemptyOut, { recursive: true });
  const marker = path.join(nonemptyOut, 'existing.txt'); writeFileSync(marker, 'protected synthetic evidence', { flag: 'wx' });
  const nonempty = spawnSync(process.execPath, [runner, '--out', nonemptyOut, '--build-only'], { cwd: repository, encoding: 'utf8', timeout: 15000 });
  assert.notEqual(nonempty.status, 0); assert.match(nonempty.stderr, /拒绝覆盖非空证据目录/);
  assert.equal(readFileSync(marker, 'utf8'), 'protected synthetic evidence');
});

test('高亮器异常时保留原文入口，不让文件查看界面崩溃', context => {
  context.mock.method(highlighter, 'highlight', () => { throw Error('模拟语法器异常'); });
  const value = highlightSyntax('public class Safe {}', 'java');
  assert.equal(value.html, undefined); assert.match(value.reason!, /保留完整原文/);
  const html = renderToStaticMarkup(<HighlightedCode text="public class Safe {}" language="java" />);
  assert.match(html, /public class Safe/); assert.doesNotMatch(html, /dangerously/);
});
