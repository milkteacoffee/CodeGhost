import { Select } from './ui/Select';
import { useState } from 'react';
import { emptyMeasurementAnnotation, type MeasurementActivity, type MeasurementAnnotationValue } from '../api/localToolMeasurementTypes';
import type { LocalToolMeasurements } from '../api/localToolMeasurements';

const numberValue = (text: string) => text.trim() ? Number(text) : null;
export function LocalToolMeasurementAnnotation({ activity, controller, disabled }: {
  activity: MeasurementActivity; controller: LocalToolMeasurements; disabled: boolean;
}) {
  const [value, setValue] = useState<MeasurementAnnotationValue>(() => activity.annotation ?? emptyMeasurementAnnotation());
  const update = (patch: Partial<MeasurementAnnotationValue>) => setValue(current => ({ ...current, ...patch }));
  return <form className="local-tool-measurement-annotation" onSubmit={event => {
    event.preventDefault();
    const { correctness, independence, humanMinutes, helpMinutes, source, actorCode, referenceCode,
      modelCny, modelBasis, otherCny, otherBasis } = value;
    void controller.annotate(activity.start.activityId, { correctness, independence, humanMinutes, helpMinutes,
      source, actorCode, referenceCode, modelCny, modelBasis, otherCny, otherBasis }, activity.annotation?.id ?? null);
  }}>
    <p>人工标注只追加修订，不修改运行事实。帮助时间单列；用户人工分钟不含研究人员分钟。正确不等于独立复用。</p>
    <div className="local-tool-measurement-grid">
      <label>正确性<Select disabled={disabled} value={value.correctness} onChange={event => update({ correctness: event.target.value as MeasurementAnnotationValue['correctness'] })}>
        <option value="unknown">未核验</option><option value="correct">人工核验正确</option><option value="incorrect">人工核验错误</option></Select></label>
      <label>独立性<Select disabled={disabled} value={value.independence} onChange={event => update({ independence: event.target.value as MeasurementAnnotationValue['independence'] })}>
        <option value="unknown">未知</option><option value="independent">用户独立完成</option><option value="assisted">需要求助</option><option value="takeover">被他人接管</option></Select></label>
      <label>用户人工分钟<input disabled={disabled} type="number" min="0" step="any" placeholder="未知留空" value={value.humanMinutes ?? ''} onChange={event => update({ humanMinutes: numberValue(event.target.value) })} /></label>
      <label>研究人员帮助分钟<input disabled={disabled} type="number" min="0" step="any" placeholder="未知留空" value={value.helpMinutes ?? ''} onChange={event => update({ helpMinutes: numberValue(event.target.value) })} /></label>
      <label>标注来源<Select disabled={disabled} value={value.source} onChange={event => update({ source: event.target.value as MeasurementAnnotationValue['source'] })}>
        <option value="selfReport">用户自报</option><option value="observerRecord">观察员记录</option></Select></label>
      <label>记录者代号<input disabled={disabled} maxLength={256} required value={value.actorCode} placeholder="不填实名" onChange={event => update({ actorCode: event.target.value })} /></label>
      <label>依据记录代号<input disabled={disabled} maxLength={256} required value={value.referenceCode} placeholder="计时/核验/账单记录代号" onChange={event => update({ referenceCode: event.target.value })} /></label>
      <label>本次全部模型费来源<Select disabled={disabled} value={value.modelBasis} onChange={event => update({ modelBasis: event.target.value as MeasurementAnnotationValue['modelBasis'], modelCny: null })}>
        <option value="unknown">沿用自动估算/未知</option><option value="invoice">人工账单核对</option><option value="estimate">人工估算</option></Select></label>
      {value.modelBasis !== 'unknown' && <label>本次全部模型费（元）<input disabled={disabled} required type="number" min="0" step="any" value={value.modelCny ?? ''} onChange={event => update({ modelCny: numberValue(event.target.value) })} /></label>}
      <label>其他直接费用来源<Select disabled={disabled} value={value.otherBasis} onChange={event => update({ otherBasis: event.target.value as MeasurementAnnotationValue['otherBasis'], otherCny: null })}>
        <option value="unknown">未知，不当零</option><option value="invoice">人工账单核对</option><option value="estimate">人工估算</option></Select></label>
      {value.otherBasis !== 'unknown' && <label>其他直接费用（元）<input disabled={disabled} required type="number" min="0" step="any" value={value.otherCny ?? ''} onChange={event => update({ otherCny: numberValue(event.target.value) })} /></label>}
    </div>
    <p className="local-tool-hint">模型费覆盖该活动全部尝试，替代该活动自动估价，不重复相加。没有账单不得选择账单核对；套餐分摊须用估算并在本地依据记录说明。</p>
    <button disabled={disabled} type="submit">追加人工标注</button>
  </form>;
}
