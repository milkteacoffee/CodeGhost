export interface BuiltinSkillSource {
  name: string;
  description: string;
  source: string;
  resources: string[];
  content: string;
  resourceContents: Record<string, string>;
}
export function builtinSkillSources(): BuiltinSkillSource[];
export function assertBuiltinSkillsCurrent(): number;
