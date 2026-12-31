/**
 * Read and validate a required DOM element by ID.
 *
 * @param id - Element ID without the leading hash.
 * @param isExpected - Type guard that validates the resolved element.
 * @returns The matching typed element.
 * @throws Error when the element is missing or fails the type guard.
 */
export function getRequiredElement<T extends HTMLElement>(
  id: string,
  isExpected: (element: HTMLElement) => element is T
): T {
  const element = document.getElementById(id);
  if (!element || !isExpected(element)) {
    throw new Error(`missing or invalid #${id}`);
  }
  return element;
}
