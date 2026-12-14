import { type ComponentProps } from 'react';
import { TaskChanges } from './TaskChanges';
import { CollapsibleDetails } from './CollapsibleDetails';

/** 每轮审查默认收起，展开才挂载查询；双端共用，关闭时释放预览与后台读取。 */
export function ResultTaskChanges(props: ComponentProps<typeof TaskChanges>) {
  return <CollapsibleDetails key={props.workspacePath + ':' + props.checkpointRunId}
    className="cg-result-review" summary="本轮变更与审查" collapseLabel="收起变更与审查" label="本轮变更与审查">
    {() => <TaskChanges {...props} inline docked />}
  </CollapsibleDetails>;
}
