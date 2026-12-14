import { createRoot } from 'react-dom/client';
import * as kv from '../api/persistentKv';
import { PersistenceStatus } from '../components/PersistenceStatus';
import '../design.css';
import '../globals.css';

await kv.hydratePersistentKv();
Object.assign(window, { __storageRecovery: kv });
const root = document.createElement('div');
document.body.append(root);
createRoot(root).render(<div id="app" style={{ padding: 24, display: 'block' }}>
  <h1>独立存储恢复测试</h1>
  <PersistenceStatus />
  <p>使用合成内容验证自动恢复和持续失败反馈。</p>
</div>);
