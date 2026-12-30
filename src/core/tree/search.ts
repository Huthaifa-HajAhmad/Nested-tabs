import type { GroupNode, TreeNode } from '../types';
import { countTreeTabs } from './lookup';

function selfMatchesQuery(
  node: GroupNode | TreeNode | { kind: 'section'; title: string },
  query: string,
): boolean {
  if (!query) return false;
  if (node.title.toLowerCase().includes(query)) return true;
  return node.kind === 'tab' && node.url.toLowerCase().includes(query);
}

export function nodeMatchesQuery(
  node: GroupNode | TreeNode | { kind: 'section'; title: string; children: TreeNode[] },
  query: string,
): boolean {
  if (!query) return true;
  if (node.title.toLowerCase().includes(query)) return true;
  if (node.kind === 'tab' && node.url.toLowerCase().includes(query)) return true;
  return node.children.some((child) => nodeMatchesQuery(child, query));
}

export function countMatchingTabs(
  nodes: TreeNode[],
  query: string,
  forceIncludeAll: boolean,
): number {
  if (!query || forceIncludeAll) return countTreeTabs(nodes);
  let count = 0;
  for (const node of nodes) {
    const selfMatch = selfMatchesQuery(node, query);
    if (node.kind === 'tab' && selfMatch) {
      count += 1 + countTreeTabs(node.children);
      continue;
    }
    count += countMatchingTabs(node.children, query, selfMatch);
  }
  return count;
}

export function resolveChildMatchSource(
  node: TreeNode,
  titleHit: boolean,
  urlHit: boolean,
  query: string,
): 'title' | 'url' | 'ancestor' | 'descendant' {
  if (titleHit) return 'title';
  if (urlHit) return 'url';
  return nodeMatchesQuery(node, query) ? 'ancestor' : 'descendant';
}
