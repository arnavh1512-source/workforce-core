/**
 * Phone or email for an urgent message (ADR-0053). That needs an outside service:
 * none is connected. This is the place for it, with a fake only.
 */
export type Page = { thread: string; company: string };
export type OwnerPager = { urgent(page: Page): Promise<void> };
export class FakePager implements OwnerPager {
  readonly sent: Page[] = [];
  async urgent(page: Page): Promise<void> {
    this.sent.push(page);
  }
}
