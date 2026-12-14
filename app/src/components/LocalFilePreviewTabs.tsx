import { memo } from 'react';
import { browseLocalFiles as browse, type LocalFilePreview } from '../api/localFileBrowser';
import { previewResourcePath } from '../api/filePreviewPresentation';
import type { TextFilePage } from '../api/textFilePage';
import { ResourceFilePreview } from './ResourceFilePreview';

/** 已打开页保留阅读位置；每个读取闭包绑定打开时的授权，绝不改用后来的目录 token。 */
export function LocalFilePreviewTabs({ previews, active, token }: {
  previews: readonly LocalFilePreview[]; active: string; token: string;
}) {
  return <>{previews.map(preview => <div key={token + ':' + preview.path} className="cg-local-preview-page"
    hidden={preview.path !== active}>
    <LocalPreview preview={preview} token={token} />
  </div>)}</>;
}

const LocalPreview = memo(function LocalPreview({ preview, token }: { preview: LocalFilePreview; token: string }) {
  return preview.kind === 'image' ? <img src={preview.content} alt={preview.path} />
      : <ResourceFilePreview path={preview.path}
        loadImage={async source => {
          const image = await browse<LocalFilePreview>({ action: 'read', token,
            path: previewResourcePath(preview.path, source) });
          if (image.kind !== 'image') { throw new Error('此资源不是可预览图片'); }
          return image.content;
        }}
        onOpenExternal={() => browse<void>({ action: 'openExternal', token, path: preview.path })}
        onOpenBrowser={() => browse<void>({ action: 'openWeb', token, path: preview.path })}
        loadText={(path, request) => browse<TextFilePage>({ action: 'readPage', token, path, ...request })}
        loadPage={request => browse<TextFilePage>({ action: 'readPage', token, path: preview.path, ...request })} />;
});
