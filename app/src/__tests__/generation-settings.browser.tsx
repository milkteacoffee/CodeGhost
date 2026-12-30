import React from 'react';
import { createRoot } from 'react-dom/client';
import { GenerationSettings } from '../components/GenerationSettings';
import { GENERATION_PRESETS, getGenerationEndpoints, saveGenerationEndpoints } from '../api/generation/registry';
import { ModelCapabilitySettings } from '../components/ModelCapabilitySettings';
import type { ModelCapabilities } from '../api/providerConfig';
import { ModalApproval } from '../components/ModalApproval';
import { setSandboxStatusCache } from '../api/sandboxState';
import { sanitizePreviewSvg, wrapPreviewDocument } from '../api/artifactPreview';
import { TaskArtifacts } from '../components/TaskArtifacts';
import { BinaryReview } from '../components/BinaryReview';
import { VideoAudioOption } from '../components/VideoAudioOption';
import { ComposerAddMenu } from '../components/ComposerAddMenu';
import '../design.css';

const output = document.createElement('pre');
output.id = 'result';
document.body.append(output);
const container = document.createElement('main');
container.style.maxWidth = '920px';
document.body.append(container);
const root = createRoot(container);
function AudioCapabilityFixture() {
  const [value, change] = React.useState<Record<string, ModelCapabilities>>({});
  return <><ModelCapabilitySettings models={['fixture-audio']} value={value} catalog={{}} onChange={change} />
    <output data-capabilities>{JSON.stringify(value)}</output></>;
}
const checks: string[] = [];
const assert = (condition: unknown, label: string) => { if (!condition) throw new Error(label); checks.push(label); };
const waitFor = async (predicate: () => boolean, label = 'DOM更新') => {
  const deadline = performance.now() + 6000;
  while (!predicate()) { if (performance.now() > deadline) throw new Error(`等待${label}超时`); await new Promise(resolve => setTimeout(resolve, 25)); }
};
const input = (label: string) => {
  const element = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (!element) throw new Error(`缺少输入框${label}`);
  return element;
};
const setInput = (label: string, value: string) => {
  const element = input(label);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
};
const click = (text: string) => {
  const button = [...container.querySelectorAll('button')].find(element => element.textContent === text);
  if (!button) throw new Error(`缺少按钮${text}`);
  button.click();
};
const select = async (label: string, value: string) => {
  const selector = `[role="combobox"][aria-label="${label}"]`;
  const beforeFrame = container.querySelector<HTMLButtonElement>(selector);
  if (!beforeFrame) throw new Error(`缺少选项${label}`);
  beforeFrame.scrollIntoView({ block: 'center' });
  await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));
  const element = container.querySelector<HTMLButtonElement>(selector);
  if (!element) throw new Error(`缺少选项${label}`);
  element.focus();
  await React.act(async () => { element.click(); });
  await waitFor(() => container.querySelector(selector)?.getAttribute('aria-expanded') === 'true', `${label}打开`);
  const options = [...container.querySelectorAll<HTMLElement>('[role="option"]')];
  const endpointLabel = label === '已保存生成端点'
    ? getGenerationEndpoints().find(endpoint => endpoint.id === value)?.label
    : undefined;
  const optionLabels: Record<string, string> = {
    '1000-characters': '每千字符',
    artifact: '每份素材',
    second: '每秒',
    custom: '自定义协议 · 显式请求/响应映射',
  };
  const option = /^\d+$/.test(value)
    ? options[Number(value)]
    : options.find(candidate => candidate.textContent?.trim() === (endpointLabel ?? optionLabels[value] ?? value));
  if (!option) throw new Error(`缺少选项${label}=${value}`);
  await React.act(async () => { option.click(); });
  await waitFor(() => container.querySelector(selector)?.getAttribute('aria-expanded') === 'false', `${label}关闭`);
  await new Promise(resolve => setTimeout(resolve, 40));
};

try {
  saveGenerationEndpoints([]);
  root.render(<GenerationSettings />);
  await waitFor(() => Boolean(container.querySelector('[aria-label="生成端点ID"]')));
  assert(container.textContent?.includes('不会自动复用文本Key') && container.textContent.includes('供应商能力仍未实测'), '设置明确凭据隔离与未验证边界');
  assert(input('生成独立密钥').type === 'password', '密钥采用密码输入，不显示已保存密钥');
  setInput('生成端点ID', 'browser-fixture'); setInput('生成端点名称', '浏览器离线夹具');
  setInput('生成端点地址', 'https://fixture.example.test/v1');
  setInput('生成模型', 'model-one,');
  await new Promise(resolve => setTimeout(resolve, 40));
  assert(input('生成模型').value === 'model-one,', '输入逗号不会被受控表单立即吞掉');
  setInput('生成模型', 'model-one, model-two'); setInput('生成尺寸', '32x32, 64x64'); setInput('生成单价', '0.2');
  await new Promise(resolve => setTimeout(resolve, 40));
  click('保存配置与密钥');
  await waitFor(() => Boolean(container.querySelector('[role="status"]')?.textContent?.includes('已保存配置')));
  const endpoint = getGenerationEndpoints()[0];
  assert(endpoint.models.length === 2 && endpoint.limits?.sizes?.length === 2, '模型与尺寸多值配置真实保存');
  assert(endpoint.pricing?.amount === 0.2 && endpoint.verified === false && endpoint.enabled === false, '计价保存不隐式启用或标记实测');
  assert(container.querySelector('[aria-label="生成端点健康与用量"]')?.textContent?.includes('未完成真实验收'), '生成健康独立展示且不冒称验证');
  setInput('生成端点地址', 'http://127.0.0.1');
  await new Promise(resolve => setTimeout(resolve, 40)); click('保存配置与密钥');
  await waitFor(() => Boolean(container.querySelector('[role="status"]')?.textContent?.includes('HTTPS')));
  assert(getGenerationEndpoints()[0].baseUrl === 'https://fixture.example.test/v1', '非法地址保存失败且保留原配置');
  setInput('生成端点地址', 'https://fixture.example.test/v1');
  setInput('生成独立密钥', 'synthetic-never-persist-secret');
  await new Promise(resolve => setTimeout(resolve, 40)); click('保存配置与密钥');
  await waitFor(() => !container.querySelector('button')?.disabled);
  assert(!JSON.stringify(localStorage).includes('synthetic-never-persist-secret'), '浏览器不把密钥写入任何本地配置');
  setInput('生成独立密钥', '');
  await new Promise(resolve => setTimeout(resolve, 40)); click('连接探测（不生成）');
  await waitFor(() => Boolean(container.querySelector('[role="status"]')?.textContent?.includes('凭据')));
  assert(!container.querySelector('button')?.disabled, '缺少凭据的连接探测明确失败并恢复按钮，不发付费请求');
  await select('生成端点预设', '1');
  await new Promise(resolve => setTimeout(resolve, 40)); await select('已保存生成端点', 'browser-fixture');
  await new Promise(resolve => setTimeout(resolve, 40));
  assert(input('生成端点ID').value === 'browser-fixture', '预设与已保存端点切换恢复配置而不复用输入框密钥');
  setInput('生成下载域名', 'cdn.example.test, media.example.test'); setInput('生成音色', 'voice-one, voice-two');
  setInput('生成时长上限', '10'); setInput('生成批量上限', '4'); setInput('生成凭据引用', 'explicit-text-fixture');
  await new Promise(resolve => setTimeout(resolve, 40));
  await select('生成币种', 'USD'); await select('生成计价单位', '1000-characters');
  await select('生成种类', 'image-edit'); await select('生成请求形态', 'custom');
  await waitFor(() => Boolean(container.querySelector('[aria-label="自定义生成映射"]')));
  const mapping = container.querySelector<HTMLTextAreaElement>('[aria-label="自定义生成映射"]')!;
  const setMapping = (value: string) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(mapping, value);
    mapping.dispatchEvent(new Event('input', { bubbles: true }));
  };
  setMapping('invalid-json');
  await new Promise(resolve => setTimeout(resolve, 40)); click('保存配置与密钥');
  await waitFor(() => Boolean(container.querySelector('[role="status"]')?.textContent?.includes('JSON')));
  assert(getGenerationEndpoints()[0].shape === 'openai-images', '无效自定义映射不能破坏已保存端点');
  setMapping(JSON.stringify({ route: '/images', auth: 'bearer', body: { prompt: '$prompt', reference: '$reference_data_url' }, output: { encoding: 'base64', field: 'image' }, reference: true }));
  container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
  await new Promise(resolve => setTimeout(resolve, 40)); click('保存配置与密钥');
  await waitFor(() => getGenerationEndpoints()[0]?.shape === 'custom');
  const mappedEndpoint = getGenerationEndpoints()[0];
  assert(mappedEndpoint.enabled && !mappedEndpoint.verified && mappedEndpoint.custom?.reference, '自定义能力启用不冒充真实验收');
  assert(mappedEndpoint.downloadHosts?.length === 2 && mappedEndpoint.limits?.voices?.length === 2 && mappedEndpoint.limits?.maxBatch === 4 && mappedEndpoint.limits?.maxSeconds === 10, '下载域、音色与生成预算经过真实表单保存');
  assert(input('生成独立密钥').disabled && mappedEndpoint.providerId === 'explicit-text-fixture' && mappedEndpoint.pricing?.currency === 'USD', '显式凭据引用禁用独立Key输入，币种独立保存');
  click('删除配置（保留凭据）');
  await waitFor(() => getGenerationEndpoints().length === 0);
  assert(container.querySelector('[role="status"]')?.textContent?.includes('系统凭据保留'), '删除仅影响端点配置，不声称删除凭据或素材');
  await select('生成端点预设', String(GENERATION_PRESETS.findIndex(item => item.id === 'openai-transcription')));
  await waitFor(() => Boolean(container.querySelector('[aria-label="ASR音频格式"]')));
  assert(input('生成模型').value === '' && !container.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked, 'ASR预设不猜模型、不开启付费路由');
  container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
  await new Promise(resolve => setTimeout(resolve, 40)); click('保存配置与密钥');
  await waitFor(() => Boolean(container.querySelector('[role="status"]')?.textContent?.includes('明确配置模型')));
  assert(getGenerationEndpoints().length === 0, '缺少ASR模型时不能启用端点');
  setInput('生成模型', 'fixture-asr-model'); setInput('ASR音频格式', 'flac');
  await new Promise(resolve => setTimeout(resolve, 40)); click('保存配置与密钥');
  await waitFor(() => Boolean(container.querySelector('[role="status"]')?.textContent?.includes('格式白名单')));
  assert(getGenerationEndpoints().length === 0, 'ASR格式白名单在真实表单中校验');
  setInput('ASR音频格式', 'mp3, wav, m4a, ogg');
  await new Promise(resolve => setTimeout(resolve, 40)); click('保存配置与密钥');
  await waitFor(() => getGenerationEndpoints()[0]?.kind === 'audio-transcription');
  assert(getGenerationEndpoints()[0].limits?.audioFormats?.length === 4 && !getGenerationEndpoints()[0].verified, 'ASR配置保存四格式，不冒充真实转写验收');
  assert(container.textContent?.includes('放手去做和许愿模式也不跳过') && container.textContent?.includes('一个端点'), 'ASR设置明确逐次审批与单路由边界');
  await select('生成请求形态', 'custom');
  await waitFor(() => Boolean(container.querySelector('[aria-label="自定义生成映射"]')));
  const asrMapping = container.querySelector<HTMLTextAreaElement>('[aria-label="自定义生成映射"]')!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(asrMapping, JSON.stringify({
    route: '/transcribe', auth: 'bearer', body: { model: '$model', audio: '$audio_base64' }, output: { encoding: 'text', field: 'result.text' },
  }));
  asrMapping.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 40)); click('保存配置与密钥');
  await waitFor(() => getGenerationEndpoints()[0]?.shape === 'custom');
  assert(getGenerationEndpoints()[0].custom?.output.encoding === 'text', 'ASR自定义请求和文本响应映射经过真实表单保存');
  click('删除配置（保留凭据）'); await waitFor(() => getGenerationEndpoints().length === 0);
  await select('生成种类', 'video'); setInput('生成端点ID', 'browser-video');
  await new Promise(resolve => setTimeout(resolve, 40));
  const videoMapping = { route: '/videos', auth: 'bearer', body: { model: '$model', prompt: '$prompt' },
    output: { encoding: 'url', field: 'result.url' }, polling: { taskIdField: 'id', route: 'https://unsafe.example.test/$task_id',
      statusField: 'status', pending: ['queued'], succeeded: ['done'], failed: ['failed'], intervalMs: 1000, maxPolls: 2 } };
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(asrMapping, JSON.stringify(videoMapping));
  asrMapping.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 40)); click('保存配置与密钥');
  await waitFor(() => Boolean(container.querySelector('[role="status"]')?.textContent?.includes('同源相对路径')));
  assert(getGenerationEndpoints().length === 0, '异步视频表单拒绝跨域轮询，不能把凭据发往任务返回的地址');
  videoMapping.polling.route = '/tasks/$task_id';
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(asrMapping, JSON.stringify(videoMapping));
  asrMapping.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 40)); click('保存配置与密钥');
  await waitFor(() => getGenerationEndpoints()[0]?.kind === 'video');
  assert(getGenerationEndpoints()[0].custom?.polling?.maxPolls === 2 && !getGenerationEndpoints()[0].verified, '异步视频有限轮询配置真实保存，但不声称供应商验收');
  assert(container.textContent?.includes('本地取消/超时不取消供应商任务'), '视频配置明示远端任务可能继续计费');
  click('删除配置（保留凭据）'); await waitFor(() => getGenerationEndpoints().length === 0);
  await select('生成端点预设', String(GENERATION_PRESETS.findIndex(item => item.id === 'qwen-speech')));
  await waitFor(() => Boolean(container.textContent?.includes('Qwen3-TTS-Flash REST语音')));
  assert(container.textContent?.includes('不是') || container.textContent?.includes('非CosyVoice或音效'), '百炼语音设置不把TTS冒充音效或CosyVoice');
  assert(container.textContent?.includes('若返回HTTP将拒绝下载'), '百炼语音明示HTTP签名产物的拒绝与费用风险');
  click('保存配置与密钥'); await waitFor(() => getGenerationEndpoints()[0]?.shape === 'qwen-speech');
  assert(!getGenerationEndpoints()[0].enabled && !getGenerationEndpoints()[0].verified && !getGenerationEndpoints()[0].providerId, '百炼语音预设默认关闭、不复用文本Key、不冒称验证');
  click('删除配置（保留凭据）'); await waitFor(() => getGenerationEndpoints().length === 0);
  await select('生成端点预设', String(GENERATION_PRESETS.findIndex(item => item.id === 'qwen-video')));
  await waitFor(() => Boolean(container.textContent?.includes('固定一次创建、最多9次同源查询')));
  assert(container.textContent?.includes('间隔15秒，总时限180秒') && container.textContent?.includes('可能继续计费'), '百炼视频表单明确实际轮询界限与远端计费边界');
  click('保存配置与密钥'); await waitFor(() => getGenerationEndpoints()[0]?.shape === 'qwen-video');
  assert(getGenerationEndpoints()[0].limits?.maxSeconds === 15 && !getGenerationEndpoints()[0].enabled, '百炼视频明确时长能力、仍须用户启用及单次审批');
  click('删除配置（保留凭据）'); await waitFor(() => getGenerationEndpoints().length === 0);
  const svg = sanitizePreviewSvg('<svg xmlns="http://www.w3.org/2000/svg"><script>parent.__SVG_EXECUTED=true</script><foreignObject><iframe src="https://forbidden.example.test/"></iframe></foreignObject><use href="https://forbidden.example.test/a"/><rect width="32" height="32" fill="green"/></svg>');
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', ''); frame.title = 'SVG安全测试'; frame.srcdoc = wrapPreviewDocument(svg.html); container.append(frame);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert(frame.getAttribute('sandbox') === '' && frame.srcdoc.includes("default-src 'none'"), 'SVG预览使用空沙箱与拒绝外联CSP');
  assert(!(window as unknown as Record<string, unknown>).__SVG_EXECUTED && !frame.srcdoc.includes('https://forbidden'), 'SVG脚本与外部引用未进入预览');
  const generated = { path: 'assets/cat.png', kind: 'image' as const, bytes: 1024, sha256: 'a'.repeat(64), mime: 'image/png', dimensions: { width: 64, height: 64 },
    endpointId: 'fixture', model: 'fixture-image', prompt: '<script>literal prompt</script>', promptOmittedCharacters: 20,
    cost: 0.2, currency: 'CNY' as const, costBasis: 'configured-estimate' as const, referencePath: 'assets/anchor.png' };
  root.render(<><TaskArtifacts artifacts={[{ id: 'generated', kind: 'change', title: generated.path, path: generated.path, status: 'ok', generated }]} />
    <BinaryReview path="deleted.png" workspacePath="D:/fixture" status="deleted" revision={0} /></>);
  await waitFor(() => Boolean(container.querySelector('[aria-label="生成记录 assets/cat.png"]')));
  const provenance = container.querySelector('[aria-label="生成记录 assets/cat.png"]')!;
  assert(provenance.textContent?.includes('64×64') && provenance.textContent.includes('非实际账单'), '成果逐项展示真实尺寸与明确标注的预估费用');
  assert(provenance.textContent?.includes('省略20字符') && provenance.textContent.includes('assets/anchor.png'), '成果展示提示词省略数与参考图来源');
  assert(!provenance.querySelector('script') && provenance.textContent?.includes('<script>'), '提示词只作为文本展示，不执行HTML');
  await waitFor(() => Boolean(container.querySelector('[aria-label="二进制文件审查"]')?.textContent?.includes('已删除')));
  assert(container.querySelector('[aria-label="二进制文件审查"]')?.textContent?.includes('原文件尺寸未读取'), '删除二进制文件不捏造尺寸或读取当前文件');
  const nativeDescriptor = Object.getOwnPropertyDescriptor(window, '__TAURI_INTERNALS__');
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yFxsAAAAASUVORK5CYII=';
  let readFailure = false;
  let lateReply: (() => void) | undefined;
  const videoBytes = Uint8Array.from([0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0]);
  const videoHash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', videoBytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const videoBase64 = btoa(String.fromCharCode(...videoBytes));
  const videoArtifact = { path: 'clip.mp4', manifestPath: 'clip.mp4.generation.json', kind: 'video' as const, mime: 'video/mp4', bytes: videoBytes.length,
    sha256: videoHash, endpointId: 'fixture', model: 'fixture-video', prompt: 'offline fixture', costBasis: 'unknown' as const };
  const revokedVideoUrls: string[] = [];
  const originalRevokeObjectURL = URL.revokeObjectURL.bind(URL);
  URL.revokeObjectURL = url => { revokedVideoUrls.push(url); originalRevokeObjectURL(url); };
  Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: { invoke: async (command: string, args: { path: string; workspacePath: string; expectedMime?: string; expectedSize?: number; expectedSha256?: string }) => {
    if (args.workspacePath !== 'D:/fixture') throw new Error('unexpected fixture workspace');
    if (command === 'read_generated_video_preview') {
      if (args.path !== videoArtifact.path || args.expectedMime !== videoArtifact.mime || args.expectedSize !== videoArtifact.bytes || args.expectedSha256 !== videoArtifact.sha256) throw new Error('generated video identity mismatch');
      return { mime: videoArtifact.mime, size: videoArtifact.bytes, content: videoBase64 };
    }
    if (command !== 'read_workspace_attachment') throw new Error('unexpected fixture IPC');
    if (readFailure) throw new Error('fixture read rejected');
    const media = { kind: 'image', name: args.path, path: args.path, size: atob(png).length, content: png, mime: 'image/png' };
    if (args.path === 'late.png') return new Promise(resolve => { lateReply = () => resolve(media); });
    if (args.path.endsWith('.wav')) return { ...media, kind: 'audio', mime: 'audio/wav', content: btoa('invalid-wave'), size: 12 };
    return media;
  } } });
  root.render(<><TaskArtifacts workspacePath="D:/fixture" artifacts={[{ id: 'preview', kind: 'change', title: 'cat.png', path: 'cat.png', status: 'ok', preview: 'image' }]} />
    <BinaryReview path="cat.png" workspacePath="D:/fixture" status="untracked" revision={0} /></>);
  await waitFor(() => Boolean(container.querySelector('[aria-label="二进制文件审查"]')?.textContent?.includes('新增图片 1×1')));
  assert(container.querySelector('[aria-label="二进制文件审查"]')?.textContent?.includes('按文件接受/拒绝'), '二进制审查读取工作区字节并展示实际尺寸与审查方式（IPC Mock）');
  container.querySelector<HTMLButtonElement>('[aria-label="预览 cat.png"]')!.click();
  await waitFor(() => (container.querySelector('img')?.naturalWidth || 0) > 0);
  assert(container.querySelector('img')?.naturalWidth === 1, '真实浏览器解码本机预览图片；无外部资源请求');
  container.querySelector('img')!.dispatchEvent(new Event('error'));
  await waitFor(() => Boolean(container.textContent?.includes('图片无法解码')));
  assert(container.textContent?.includes('检查原文件'), '模拟图片解码失败时明确提示而非空白');
  container.querySelector<HTMLButtonElement>('[aria-label="预览 cat.png"]')!.click();
  await waitFor(() => !container.querySelector('.task-artifacts-preview'));
  root.render(<BinaryReview path="late.png" workspacePath="D:/fixture" status="modified" revision={0} />);
  await waitFor(() => Boolean(lateReply));
  root.render(<BinaryReview path="deleted.png" workspacePath="D:/fixture" status="deleted" revision={1} />);
  await waitFor(() => Boolean(container.textContent?.includes('已删除')));
  lateReply!(); await new Promise(resolve => setTimeout(resolve, 40));
  assert(container.textContent?.includes('已删除'), '切换文件后迟到的二进制读取不能串入新审查');
  readFailure = true;
  root.render(<BinaryReview path="failed.png" workspacePath="D:/fixture" status="modified" revision={2} />);
  await waitFor(() => Boolean(container.textContent?.includes('fixture read rejected')));
  assert(container.textContent?.includes('不代表没有改动'), '二进制审查失败不假装没有Diff');
  readFailure = false;
  root.render(<TaskArtifacts workspacePath="D:/fixture" artifacts={[{ id: 'audio', kind: 'change', title: 'bad.wav', path: 'bad.wav', status: 'ok', preview: 'audio' }]} />);
  await waitFor(() => Boolean(container.querySelector('[aria-label="预览 bad.wav"]')));
  container.querySelector<HTMLButtonElement>('[aria-label="预览 bad.wav"]')!.click();
  await waitFor(() => Boolean(container.querySelector('audio')) || Boolean(container.textContent?.includes('音频无法解码')));
  container.querySelector('audio')?.dispatchEvent(new Event('error'));
  await waitFor(() => Boolean(container.textContent?.includes('音频无法解码')));
  assert(container.textContent?.includes('检查原文件'), '无效音频预览明确报告解码失败');
  const videoArtifactEntry = { id: 'video-preview', kind: 'change' as const, title: videoArtifact.path, path: videoArtifact.path, status: 'ok' as const,
    preview: 'video' as const, generated: videoArtifact };
  root.render(<TaskArtifacts workspacePath="D:/fixture" artifacts={[videoArtifactEntry]} />);
  await waitFor(() => Boolean(container.querySelector('.generated-result-open')));
  container.querySelector<HTMLButtonElement>('.generated-result-open')!.click();
  await waitFor(() => Boolean(container.querySelector('video[controls]')));
  const videoElement = container.querySelector<HTMLVideoElement>('video[controls]')!;
  assert(videoElement.preload === 'metadata' && videoElement.src.startsWith('blob:'), '生成视频使用带控件播放器与本机Blob URL');
  const blobUrl = videoElement.src;
  videoElement.dispatchEvent(new Event('error'));
  await waitFor(() => Boolean(container.textContent?.includes('视频无法解码或播放')));
  assert(revokedVideoUrls.includes(blobUrl), '视频播放失败立即回收Blob URL');
  container.querySelector<HTMLButtonElement>('.generated-result-open')!.click();
  root.render(<TaskArtifacts workspacePath="D:/fixture" artifacts={[{ ...videoArtifactEntry, id: 'not-generated', generated: undefined,
    path: 'ordinary.mp4', title: 'ordinary.mp4', preview: undefined }]} />);
  await waitFor(() => !container.querySelector('video'));
  assert(!container.querySelector('[aria-label="预览 ordinary.mp4"]'), '普通MP4文件不开放预览入口');
  if (nativeDescriptor) Object.defineProperty(window, '__TAURI_INTERNALS__', nativeDescriptor);
  else Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  URL.revokeObjectURL = originalRevokeObjectURL;
  root.render(<AudioCapabilityFixture />);
  await waitFor(() => Boolean(container.querySelector('#capability-audioInput')));
  const audioCapability = container.querySelector<HTMLSelectElement>('#capability-audioInput')!;
  assert(audioCapability.value === '' && container.textContent?.includes('未知也不直传'), '模型能力默认未知，音频不因名称或默认值自动外发');
  audioCapability.value = 'true'; audioCapability.dispatchEvent(new Event('change', { bubbles: true }));
  await waitFor(() => Boolean(container.querySelector('[data-capabilities]')?.textContent?.includes('"audioInput":true')));
  assert(audioCapability.value === 'true', '用户可以显式声明ChatCompletions音频输入能力');
  audioCapability.value = 'false'; audioCapability.dispatchEvent(new Event('change', { bubbles: true }));
  await waitFor(() => Boolean(container.querySelector('[data-capabilities]')?.textContent?.includes('"audioInput":false')));
  click('恢复此模型默认能力');
  await waitFor(() => audioCapability.value === '');
  assert(!container.querySelector('[data-capabilities]')?.textContent?.includes('audioInput'), '清除音频声明后恢复保守默认，而不是保持允许');
  setSandboxStatusCache({ enabled: false, available: false, reason: '离线浏览器夹具',
    capability_note: '不执行命令', failure_policy: 'refuse' });
  let approved = 0; let approveAll = 0;
  for (const toolName of ['transcribe_audio', 'generate_image', 'generate_video', 'generate_audio', 'generate_asset_batch']) {
    root.render(<ModalApproval pending={{ toolName, summary: '合成费用确认', detail: '不包含二进制', highRisk: true }}
      onApprove={() => { approved++; }} onReject={() => {}} onApproveAll={() => { approveAll++; }} />);
    await waitFor(() => Boolean(container.querySelector('[role="dialog"]')));
    await new Promise(resolve => setTimeout(resolve, 30));
    assert(![...container.querySelectorAll('button')].some(button => button.textContent === '全部放行'), `${toolName}费用审批不显示误导的全部放行按钮`);
    assert(container.textContent?.includes('当前费用、端点和输入内容'), `${toolName}审批明确单次计费外发边界`);
    click('允许执行');
  }
  assert(approved === 5 && approveAll === 0, '真实费用审批DOM只发出逐次批准');
  root.render(<ModalApproval pending={{ toolName: 'write_file', summary: '合成普通编辑', detail: '', highRisk: false }}
    onApprove={() => {}} onReject={() => {}} onApproveAll={() => { approveAll++; }} />);
  await waitFor(() => [...container.querySelectorAll('button')].some(button => button.textContent === '全部放行'));
  click('全部放行'); assert(approveAll === 1, '普通编辑原有全部放行行为保留');
  root.render(<ModalApproval pending={{ toolName: 'exec_command', summary: '合成高风险命令', detail: '', highRisk: true }}
    onApprove={() => {}} onReject={() => {}} />);
  await waitFor(() => Boolean(container.textContent?.includes('可能不可撤销')));
  assert(container.textContent?.includes('无沙箱隔离'), '普通高风险命令仍显示本机环境与不可撤销风险');
  const videoAudioSelections: boolean[] = [];
  const renderVideoAudio = (checked: boolean, disabled = false) => root.render(<VideoAudioOption checked={checked}
    disabled={disabled} onChange={value => { videoAudioSelections.push(value); renderVideoAudio(value); }} />);
  renderVideoAudio(false);
  await waitFor(() => Boolean(container.querySelector('input[type="checkbox"]')));
  const videoAudio = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  assert(!videoAudio.checked, '视频音轨默认关闭，开启不等于批准上传');
  assert(container.textContent?.includes('发送时逐次确认是否向语音识别服务发送音频') && container.textContent?.includes('批准后才会产生外发及费用'), '视频音轨选项明确逐次费用审批与外发边界');
  videoAudio.click(); await waitFor(() => videoAudio.checked);
  videoAudio.click(); await waitFor(() => !videoAudio.checked);
  assert(JSON.stringify(videoAudioSelections) === '[true,false]', '视频音轨本机提取可显式启用与关闭');
  renderVideoAudio(false, true); await waitFor(() => videoAudio.disabled); videoAudio.click();
  assert(videoAudioSelections.length === 2, '归档会话不能改变视频音轨选项');
  const addActions: string[] = [];
  function AddFixture({ disabled = false }: { disabled?: boolean }) {
    const [checked, setChecked] = React.useState(false);
    return <ComposerAddMenu disabled={disabled} includeVideoAudio={checked} onVideoAudioChange={setChecked}
      onAttach={() => addActions.push('attach')} onReference={() => addActions.push('reference')} onCommand={() => addActions.push('command')} />;
  }
  root.render(<AddFixture />);
  await waitFor(() => Boolean(container.querySelector('[aria-label="添加内容"]')));
  assert(!container.querySelector('.video-audio-option'), '默认输入区不展示视频选项和技术说明');
  const addTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="添加内容"]')!;
  for (const [label, action] of [['添加附件', 'attach'], ['引用项目文件', 'reference'], ['打开斜杠命令', 'command']]) {
    addTrigger.click();
    await waitFor(() => addTrigger.getAttribute('aria-expanded') === 'true');
    const target = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`) ?? [...container.querySelectorAll('button')].find(button => button.textContent === label)!;
    target.click(); await waitFor(() => addTrigger.getAttribute('aria-expanded') === 'false');
    assert(addActions.at(-1) === action, `${label}通过统一入口触发且只收起菜单`);
  }
  addTrigger.click(); await waitFor(() => Boolean(container.querySelector('.video-audio-option')));
  const addToggle = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  assert(!addToggle.checked, '统一入口的视频转写默认关闭');
  addToggle.click(); await waitFor(() => addToggle.checked);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await waitFor(() => addTrigger.getAttribute('aria-expanded') === 'false');
  assert(document.activeElement === addTrigger, 'Escape关闭选项并返回键盘焦点');
  addTrigger.click(); await waitFor(() => Boolean(container.querySelector('input[type="checkbox"]')));
  assert(container.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked, '重开添加菜单保留本会话转写选择');
  root.render(<AddFixture disabled />); await waitFor(() => {
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="添加内容"]');
    return !!trigger?.disabled && trigger.getAttribute('aria-expanded') === 'false';
  });
  assert(!container.querySelector('.composer-add-panel'), '归档会话禁用入口并关闭已打开的菜单');
  output.textContent = JSON.stringify({ status: 'passed', evidence: '真实React DOM / 离线浏览器；不是原生桌面或供应商验收', checks });
} catch (error) {
  output.textContent = JSON.stringify({ status: 'failed', error: error instanceof Error ? error.stack : String(error), checks });
}
