import { deliveryBase, normalizeTarget } from './delivery';
import type { PublishItem } from './delivery';

/** 发布对话框里的一行：选中的文件或文件夹，以及文件夹里面的每一层 */
export interface TreeNode {
  /** 文件的 key，或以 / 结尾的文件夹 */
  source: string;
  /** 不改名时显示的名字：选中项是去掉共同目录后的路径，里面的各层是它自己那一段 */
  name: string;
  folder: boolean;
  size: number;
  depth: number;
  children: TreeNode[];
}

export interface TreeState {
  /** 改过的名字：源 → 新名字（可以带 / 放进子目录） */
  renames: Record<string, string>;
  /** 勾选状态有变化的行：源 → 是否发布。没有记录的行跟着上一级走，选中项默认发布 */
  include: Record<string, boolean>;
}

export interface TreeRow {
  node: TreeNode;
  /** 在交付目录里的相对路径 */
  target: string;
  included: boolean;
  /** 文件夹的勾选框：全选、全不选，或者里面只选了一部分 */
  check: 'on' | 'off' | 'mixed';
  changed: boolean;
  problem?: string;
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** roots 是选中的文件和文件夹；contents 是每个选中文件夹里列出来的文件 */
export function buildTree(roots: { source: string; size: number }[], contents: Map<string, { key: string; size: number }[]>): TreeNode[] {
  const base = deliveryBase(roots.map((r) => r.source));
  return roots.map((root) => {
    const folder = root.source.endsWith('/');
    const node: TreeNode = { source: root.source, name: root.source.slice(base.length).replace(/\/$/, ''), folder, size: root.size, depth: 0, children: [] };
    if (!folder) return node;
    const folders = new Map<string, TreeNode>([[root.source, node]]);
    for (const file of contents.get(root.source) ?? []) {
      let parent = node;
      const segments = file.key.slice(root.source.length).split('/');
      segments.forEach((name, i) => {
        const last = i === segments.length - 1;
        const source = last ? file.key : `${parent.source}${name}/`;
        let child = last ? undefined : folders.get(source);
        if (!child) {
          child = { source, name, folder: !last, size: last ? file.size : 0, depth: parent.depth + 1, children: [] };
          parent.children.push(child);
          if (!last) folders.set(source, child);
        }
        parent = child;
      });
    }
    for (const f of folders.values()) f.children.sort((a, b) => Number(b.folder) - Number(a.folder) || collator.compare(a.name, b.name));
    return node;
  });
}

/**
 * 按改名和勾选算出每一行的目标路径和状态，以及提交给发布接口的 items。
 * items 只包含选中项和有变化的行：没有变化的文件由它所在的文件夹带上。
 */
export function resolveTree(tree: TreeNode[], state: TreeState): { rows: Map<string, TreeRow>; items: PublishItem[]; files: number; size: number } {
  const rows = new Map<string, TreeRow>();
  const items: PublishItem[] = [];
  const byTarget = new Map<string, TreeRow[]>();
  let files = 0;
  let size = 0;

  /** inherited：没有单独提交这一行时，服务端会把它放到哪；null 表示不发布 */
  const visit = (node: TreeNode, parent: TreeRow | null, inherited: string | null): { on: number; off: number } => {
    const raw = state.renames[node.source] ?? node.name;
    const name = normalizeTarget(raw);
    const row: TreeRow = {
      node,
      target: parent ? `${parent.target}/${name ?? raw}` : (name ?? raw),
      included: state.include[node.source] ?? parent?.included ?? true,
      check: 'on',
      changed: name !== node.name,
    };
    rows.set(node.source, row);

    if (row.included && (parent === null || row.target !== inherited)) items.push({ source: node.source, target: row.target });
    else if (!row.included && inherited !== null) items.push({ source: node.source, exclude: true });

    const count = { on: 0, off: 0 };
    if (!node.folder) {
      count[row.included ? 'on' : 'off']++;
      if (row.included) {
        files++;
        size += node.size;
        const same = byTarget.get(row.target);
        if (same) same.push(row);
        else byTarget.set(row.target, [row]);
      }
    }
    for (const child of node.children) {
      const sub = visit(child, row, row.included ? `${row.target}/${child.name}` : null);
      count.on += sub.on;
      count.off += sub.off;
    }
    // 内容还没列出来的文件夹按它自己的勾选状态算
    if (node.folder && node.children.length === 0) count[row.included ? 'on' : 'off']++;
    row.check = count.off === 0 ? 'on' : count.on === 0 ? 'off' : 'mixed';
    if (name === null && count.on > 0) row.problem = '名字无效';
    return count;
  };
  for (const root of tree) {
    const before = items.length;
    visit(root, null, null);
    // 没勾选的选中项里有重新勾选的行时，要先把它整个排除
    if (!rows.get(root.source)!.included && items.length > before) items.splice(before, 0, { source: root.source, exclude: true });
  }
  for (const same of byTarget.values()) if (same.length > 1) for (const row of same) row.problem ??= '和另一个文件重名';
  return { rows, items, files, size };
}

/** 勾选或取消一行：里面的各层跟着它走，所以清掉它们各自的记录 */
export function toggleInclude(state: TreeState, source: string, included: boolean): TreeState {
  const include: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(state.include)) {
    if (!(source.endsWith('/') && key.startsWith(source) && key !== source)) include[key] = value;
  }
  include[source] = included;
  return { ...state, include };
}
