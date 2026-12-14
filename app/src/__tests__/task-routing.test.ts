import assert from 'node:assert/strict';
import { DEFAULT_TASK_ROUTE, taskModel, type TaskClass } from '../api/taskRouting';
import { getModelRoutingConfig, saveModelRoutingConfig, type ModelRouteTarget } from '../api/providerConfig';

// 本用例只需要同步的偏好存储，不触碰真实 localStorage。
const storage = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  },
});

const strong: ModelRouteTarget = { providerId: 'qwen', model: 'strong-model' };
const mid: ModelRouteTarget = { providerId: 'qwen', model: 'mid-model' };
const cheap: ModelRouteTarget = { providerId: 'qwen', model: 'cheap-model' };
const fallback: ModelRouteTarget = { providerId: 'deepseek', model: 'fallback-model' };

// 1. 默认路由表固定：五类任务各自绑定到预期档位。
assert.deepEqual(DEFAULT_TASK_ROUTE, {
  plan: 'strong',
  edit: 'mid',
  inspect: 'cheap',
  summarize: 'cheap',
  classify: 'cheap',
});

// 2. 未配置 cheapModel 时，三类轻任务必须回退到调用方给的 fallback，而不是抛错或返回 undefined。
saveModelRoutingConfig({ ...getModelRoutingConfig(), cheapModel: undefined, strategy: 'single' });
for (const task of ['inspect', 'summarize', 'classify'] as TaskClass[]) {
  assert.deepEqual(taskModel(task, fallback), fallback, `${task} 缺 cheap 配置时应回退`);
}

// 3. 配置了 cheapModel 后，轻任务走 cheap，且与策略无关（单模型策略下同样生效）。
saveModelRoutingConfig({ ...getModelRoutingConfig(), cheapModel: cheap, strategy: 'single' });
for (const task of ['inspect', 'summarize', 'classify'] as TaskClass[]) {
  assert.deepEqual(taskModel(task, strong), cheap, `${task} 应固定用 cheap 档`);
}

// 4. 单模型策略下，plan / edit 一律沿用调用方传入的主模型，不做拆分。
assert.deepEqual(taskModel('plan', strong), strong, '单模型策略下 plan 不做架构拆分');
assert.deepEqual(taskModel('edit', mid), mid, '单模型策略下 edit 沿用传入模型');

// 5. 架构-执行双模型策略下，plan 走 architect、edit 走 executor。
saveModelRoutingConfig({
  ...getModelRoutingConfig(),
  strategy: 'architect-executor',
  architect: strong,
  executor: mid,
  cheapModel: cheap,
});
assert.deepEqual(taskModel('plan', fallback), strong, 'plan 应走 architect');
assert.deepEqual(taskModel('edit', fallback), mid, 'edit 应走 executor');

// 6. 双模型策略但 architect / executor 缺失时，回退到调用方模型，避免路由到空配置。
saveModelRoutingConfig({
  ...getModelRoutingConfig(),
  strategy: 'architect-executor',
  architect: undefined,
  executor: undefined,
  cheapModel: undefined,
});
assert.deepEqual(taskModel('plan', fallback), fallback, 'architect 缺失时回退');
assert.deepEqual(taskModel('edit', fallback), fallback, 'executor 缺失时回退');

// 7. 轻任务优先级高于双模型策略：即使配了 architect / executor，inspect 仍走 cheap。
saveModelRoutingConfig({
  ...getModelRoutingConfig(),
  strategy: 'architect-executor',
  architect: strong,
  executor: mid,
  cheapModel: cheap,
});
assert.deepEqual(taskModel('inspect', strong), cheap, 'cheap 类任务不受双模型策略影响');
assert.deepEqual(taskModel('summarize', mid), cheap, 'summarize 与 inspect 同档');
assert.deepEqual(taskModel('classify', fallback), cheap, 'classify 与 inspect 同档');

// 8. 读出的是落库后的等价配置（结构化克隆），值一致但不保证同引用；
//    路由层只能依赖值语义，不能拿对象身份做缓存键。
saveModelRoutingConfig({ ...getModelRoutingConfig(), strategy: 'single', cheapModel: cheap });
assert.deepEqual(taskModel('inspect', strong), cheap, 'cheap 命中时透出等价配置');
assert.notEqual(taskModel('inspect', strong), cheap, '配置经存储往返后不再是同一引用');

console.log('任务分级路由测试通过：默认档位、cheap 回退、双模型拆分与缺失回退');
