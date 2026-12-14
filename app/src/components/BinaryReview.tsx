import { useEffect, useState } from 'react';
import { describeReviewMedia } from '../api/binaryReview';

export function BinaryReview({ path, workspacePath, status, revision }: { path: string; workspacePath: string; status: string; revision: number }) {
  const [description, setDescription] = useState('正在读取二进制文件信息…');
  useEffect(() => {
    let cancelled = false;
    if (status === 'deleted') { setDescription('二进制文件已删除；原文件尺寸未读取，请按文件接受或拒绝删除'); return; }
    setDescription('正在读取二进制文件信息…');
    void describeReviewMedia(path, workspacePath).then(value => {
      if (!cancelled) setDescription(`${status === 'added' || status === 'untracked' ? '新增' : '变更'}${value}`);
    }, error => {
      if (!cancelled) setDescription(`无法读取二进制文件信息：${error instanceof Error ? error.message : String(error)}；不代表没有改动`);
    });
    return () => { cancelled = true; };
  }, [path, workspacePath, status, revision]);
  return <div className="empty-review" role="status" aria-label="二进制文件审查">{description}</div>;
}
