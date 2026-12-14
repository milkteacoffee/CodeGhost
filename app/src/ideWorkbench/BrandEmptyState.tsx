import logo from '../../public/icon-codeghost.svg?raw';

/** 与官网复用同一产品标志，随 Webview 打包，不依赖外部图片请求。 */
export function BrandEmptyState({ english = false }: { english?: boolean }) {
  return <div className="ide-empty ide-brand-empty">
    <div className="ide-brand-logo" aria-hidden="true" dangerouslySetInnerHTML={{ __html: logo }} />
    <h1>CodeGhost</h1><p>{english ? 'Bring your goals to life, with less effort' : '让需求落地，让你更省心'}</p>
    <small>{english ? '@ reference files, / commands, Enter to send' : '@ 引用文件，/ 调用命令，Enter 发送'}</small>
  </div>;
}
