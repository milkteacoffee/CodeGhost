import { useEffect, useRef, useState } from 'react';
import { validateTextPage, type TextPageLoader } from '../api/textFilePage';

export function PreviewExcerpt({ load }: { load: TextPageLoader }) {
  const [text, setText] = useState('正在预览…');
  const loader = useRef(load);
  useEffect(() => {
    let current = true;
    const request = { offset: 0, maxCharacters: 2400, maxLines: 35 };
    void loader.current(request).then(value => {
      const page = validateTextPage(value, request);
      if (current) setText(page.text.slice(0, 2400) || '空文件');
    }).catch(() => { if (current) setText('暂时无法预览正文，点击文件查看。'); });
    return () => { current = false; };
  }, []);
  return <pre className="turn-file-excerpt">{text}</pre>;
}
