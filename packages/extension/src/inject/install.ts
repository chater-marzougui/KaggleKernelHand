/**
 * Puts an adapter on the page once. A tab that was open during an update of the
 * extension still has the old one, which may lack methods, so replace that.
 */
export function install<T extends object>(
  win: any,
  name: string,
  build: string,
  create: (previous?: any) => T,
): void {
  const key = Symbol.for(name);
  if (win[key]?.build === build) return;
  win[key] = Object.assign(create(win[key]), { build });
}
