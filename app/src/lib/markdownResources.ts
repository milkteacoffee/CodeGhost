import { createContext, useContext } from 'react';

export const MarkdownResourceContext = createContext<((path: string) => Promise<string>) | undefined>(undefined);
export const useMarkdownResources = () => useContext(MarkdownResourceContext);
