import type { Message, Session } from '../data/types';

export function sessionTurnFixture(): Session {
  const messages: Message[] = Array.from({ length: 600 }, (_, index) => ({
    t: index % 3 === 0 ? 'user' : index % 3 === 1 ? 'text' : 'tools',
    text: `FIXTURE_${index} 合成开发记录，不能视为真实验收`,
  }));
  messages[599] = {
    t: 'tools', rows: [{ icon: 'edit', path: 'src/fixture.ts', text: '合成改动' }],
    verification: { status: 'failed', command: 'npm test' },
  };
  return {
    id: 'parity-fixture', title: '合成200轮会话', model: 'fixture', time: '', status: 'done',
    badge: ['done', '完成'], meta: '', chips: [], files: [], messages, turnCount: 200,
    workspacePath: '/workspace/fixture',
  };
}
