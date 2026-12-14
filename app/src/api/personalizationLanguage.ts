export const PERSONALIZATION_LANGUAGES = [
  { id: 'plain', label: '白话文', keywords: 'baihuawen bhw 中文 chinese', prompt: '用清晰自然的白话文交流。' },
  { id: 'dialect', label: '方言', keywords: 'fangyan fy', prompt: '' },
  { id: 'chinglish', label: '中英混排（Chinglish）', keywords: 'zhongyinghunpai zyhp english', prompt: '用自然的中英混排交流，专业术语可用英文，解释以中文为主。' },
  { id: 'english', label: '纯英文', keywords: 'chunyingwen cyw english', prompt: 'Respond in English, keeping code, identifiers and error messages accurate.' },
  { id: 'classical', label: '文言文', keywords: 'wenyanwen wyw classical', prompt: '可用简洁文言文解释，代码、命令和专业术语保持准确。' },
  { id: 'light-novel', label: '二次元轻小说语言', keywords: 'erciyuan qingxiaoshuo ecy qxs anime', prompt: '用轻小说式的亲切叙述和适量语气词交流，技术步骤保持清楚，不添加无关剧情。' },
  { id: 'translated', label: '翻译腔', keywords: 'fanyiqiang fyq translated', prompt: '使用轻松的翻译腔口吻，避免冗长套话，保留技术说明的准确性。' },
] as const;
export const PERSONALIZATION_DIALECTS = [
  { id: 'cantonese', label: '粤语', keywords: 'yueyu yy guangdong gd cantonese', prompt: '粤语口吻' },
  { id: 'sichuan', label: '四川话（川渝）', keywords: 'sichuanhua sch chuanyu cy 重庆 chongqing cq', prompt: '川渝口吻' },
  { id: 'northeast', label: '东北话', keywords: 'dongbeihua dbh dongbei db northeast', prompt: '东北口吻' },
  { id: 'shanghai', label: '上海话（沪语）', keywords: 'shanghaihua shh huyu hy', prompt: '沪语口吻' },
  { id: 'tianjin', label: '天津话', keywords: 'tianjinhua tjh tianjin tj', prompt: '天津话口吻' },
  { id: 'minnan', label: '闽南语', keywords: 'minnanyu mny minnan mn hokkien', prompt: '闽南语口吻' },
  { id: 'taiwan', label: '台湾腔', keywords: 'taiwanqiang twq taiwan tw', prompt: '台湾口吻' },
  { id: 'henan', label: '河南话', keywords: 'henanhua hnh henan hn', prompt: '河南话口吻' },
] as const;
export type PersonalizationLanguage = typeof PERSONALIZATION_LANGUAGES[number]['id'];
export type PersonalizationDialect = typeof PERSONALIZATION_DIALECTS[number]['id'];

/** 预览、主任务和陪伴共用语言目录，口吻不能修改代码或任务权限。 */
export function personalizationLanguageInstruction(language: PersonalizationLanguage, dialect: PersonalizationDialect): string {
  return language === 'dialect'
    ? `日常解释使用${PERSONALIZATION_DIALECTS.find(item => item.id === dialect)!.prompt}，代码、命令和专业术语保持原样。`
    : PERSONALIZATION_LANGUAGES.find(item => item.id === language)!.prompt;
}
