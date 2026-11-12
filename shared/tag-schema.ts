import { validateTag } from './types';

export interface TagSpec {
  key: string;
  /** 给人看的名称 */
  label: string;
  /** 给接口调用方（脚本、AI）看的说明 */
  description: string;
  values: { value: string; label: string }[];
  /** true：只能用 values 里的值；false：values 只是常用值，可以写别的 */
  closed: boolean;
}

/**
 * 标签约定，界面和接口共用一份。
 * 键和值都是 ASCII 的小写 snake_case（OSS 标签不支持中文），中文名称只用于显示。
 */
export const TAG_SCHEMA: TagSpec[] = [
  {
    key: 'task',
    label: '任务',
    description: '采集的任务，小写 snake_case',
    values: ['pick_place', 'open_drawer', 'fold_cloth', 'pour', 'navigation'].map((value) => ({ value, label: value })),
    closed: false,
  },
  {
    key: 'robot',
    label: '本体',
    description: '机器人本体或采集设备',
    values: ['franka', 'ur5', 'aloha', 'unitree_g1', 'agibot_g1'].map((value) => ({ value, label: value })),
    closed: false,
  },
  {
    key: 'scene',
    label: '场景',
    description: '采集场景',
    values: ['tabletop', 'kitchen', 'warehouse', 'household', 'sim'].map((value) => ({ value, label: value })),
    closed: false,
  },
  {
    key: 'qc',
    label: '质检',
    description: '质检结论。没有这个标签表示还没质检',
    values: [
      { value: 'pass', label: '通过' },
      { value: 'fail', label: '不通过' },
      { value: 'review', label: '待复核' },
    ],
    closed: true,
  },
  {
    key: 'qc_reason',
    label: '质检原因',
    description: 'qc 为 fail 或 review 时的主要原因；qc 为 pass 时不写',
    values: [
      { value: 'blur', label: '模糊或失焦' },
      { value: 'dark', label: '过暗' },
      { value: 'overexposed', label: '过曝' },
      { value: 'occluded', label: '遮挡' },
      { value: 'shaky', label: '抖动严重' },
      { value: 'truncated', label: '不完整或中断' },
      { value: 'corrupt', label: '文件损坏' },
      { value: 'off_task', label: '内容与任务不符' },
      { value: 'duplicate', label: '重复' },
      { value: 'privacy', label: '含隐私内容' },
      { value: 'desync', label: '多路不同步' },
      { value: 'other', label: '其它' },
    ],
    closed: true,
  },
  {
    key: 'qc_by',
    label: '质检人',
    description: '谁给的质检结论：human 或 ai，可以带名字，例如 human:alice、ai:qwen-vl',
    values: [
      { value: 'human', label: '人工' },
      { value: 'ai', label: 'AI' },
    ],
    closed: false,
  },
  {
    key: 'success',
    label: '任务成功',
    description: '这一条里任务是否完成',
    values: [
      { value: 'true', label: '成功' },
      { value: 'false', label: '失败' },
    ],
    closed: true,
  },
  {
    key: 'split',
    label: '数据划分',
    description: '训练、验证或测试集',
    values: ['train', 'val', 'test'].map((value) => ({ value, label: value })),
    closed: true,
  },
  { key: 'operator', label: '采集员', description: '采集员的编号或名字', values: [], closed: false },
];

const BY_KEY = new Map(TAG_SCHEMA.map((s) => [s.key, s]));

export function tagSpec(key: string): TagSpec | undefined {
  return BY_KEY.get(key);
}

/** 字符和长度合法，而且约定了固定取值的键只能用约定的值 */
export function validateTagValue(key: string, value: string): string | null {
  const problem = validateTag(key, value);
  if (problem) return problem;
  const spec = BY_KEY.get(key);
  if (spec?.closed && !spec.values.some((v) => v.value === value)) {
    return `${key} 只能是 ${spec.values.map((v) => v.value).join(' / ')}`;
  }
  return null;
}
