import type { TabNode, TreeNode } from '../core/types';

export function collectTabsInNodes(nodes: TreeNode[], out: TabNode[]): void {
  for (const node of nodes) {
    if (node.kind === 'tab') {
      out.push(node);
    }
    collectTabsInNodes(node.children, out);
  }
}
