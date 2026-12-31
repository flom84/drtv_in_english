export function getRequiredElement<T extends HTMLElement>(
  id: string,
  isExpected: (element: HTMLElement) => element is T,
): T {
  const element = document.getElementById(id);
  if (!element || !isExpected(element)) {
    throw new Error(`missing or invalid #${id}`);
  }
  return element;
}
