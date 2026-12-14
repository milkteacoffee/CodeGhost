/** 本地历史来源绑定内容摘要，页面替换或删除后旧引用不得指向别的正文。 */
export interface HistoryReference {
  sessionId: string;
  page: string;
  index: number;
  digest: string;
  position: number;
  checkpoint?: boolean;
}

export interface HistoryHit {
  sourceId: string;
  sessionId: string;
  messageId?: string;
  position: number;
  kind: string;
  createdAt?: string;
  excerpt: string;
  score: number;
}

export interface HistorySearchResult {
  items: HistoryHit[];
  nextCursor?: string;
  trust: string;
}

export interface FactSource {
  check?: import('./projectFactChecks').FactCheck;
  kind: 'user' | 'history' | 'file' | 'model';
  ref: string;
  digest?: string;
}

export interface FactVersion {
  id: string;
  version: number;
  parentVersion?: number;
  title: string;
  content: string;
  state: 'candidate' | 'active' | 'retired' | 'deleted';
  source: FactSource;
  reason: string;
  createdAt: string;
  verified: false;
}
