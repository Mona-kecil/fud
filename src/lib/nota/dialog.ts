export function cycleFocus(event: KeyboardEvent, dialog: HTMLElement) {
  if (event.key !== "Tab") return;
  const choices = [
    ...dialog.querySelectorAll<HTMLElement>(
      'summary, button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), [tabindex="0"]',
    ),
  ];
  const first = choices[0];
  const last = choices.at(-1);
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first?.focus();
  }
}
