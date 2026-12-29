/**
 * Whether the header's name, day and buttons fit on one line. The page's width says so roughly (styles.css, 900px), but
 * what is in the header changes (the Chat button comes and goes, the chat panel narrows the page), so the header is
 * measured as well: where the one-line layout would overlap, it takes the two-line one (`stacked`).
 */
export function fitHeader(header: HTMLElement): void {
  header.classList.remove("stacked");
  const day = header.querySelector<HTMLElement>(".day-bar");
  const title = header.querySelector<HTMLElement>("h1");
  const account = header.querySelector<HTMLElement>(".account");
  // Already two lines by the page's width: the day bar then has no box of its own.
  if (!day || !title || !account || getComputedStyle(day).display === "contents") return;
  const gap = 8;
  const t = title.getBoundingClientRect();
  const d = day.getBoundingClientRect();
  const a = account.getBoundingClientRect();
  const overlaps = t.right + gap > d.left || d.right + gap > a.left || a.height > t.height * 1.8;
  header.classList.toggle("stacked", overlaps);
}
