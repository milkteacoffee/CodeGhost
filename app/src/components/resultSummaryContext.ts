import { createContext } from 'react';
import type { TaskFollowupKind } from '../api/taskCompletion';

/** 对话结果首行已有摘要与一项主操作，展开后仅补充未展示的操作和证据。 */
export const ResultSummaryContext = createContext<TaskFollowupKind | 'summary' | undefined>(undefined);
