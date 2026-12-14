export interface ComposerInput<Attachment, Reference, Editing> {
  draft: string;
  attachments: Attachment[];
  references: Reference[];
  editing: Editing | null;
}

/** 只消费原提交快照；同路径重加的附件和重新引用的消息属于新输入。 */
export function remainingComposerInput<Attachment, Reference, Editing>(
  current: ComposerInput<Attachment, Reference, Editing>,
  submitted: ComposerInput<Attachment, Reference, Editing>,
): ComposerInput<Attachment, Reference, Editing> {
  const sameEdit = current.editing === submitted.editing;
  return {
    draft: sameEdit && current.draft === submitted.draft ? '' : current.draft,
    attachments: current.attachments.filter(item => !submitted.attachments.includes(item)),
    references: current.references.filter(item => !submitted.references.includes(item)),
    editing: sameEdit ? null : current.editing,
  };
}
