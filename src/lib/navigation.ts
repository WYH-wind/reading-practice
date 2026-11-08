type Guard = () => Promise<boolean>;
const guards = new Set<Guard>();
export function registerNavigationGuard(guard: Guard) {
  guards.add(guard);
  return () => {
    guards.delete(guard);
  };
}
export function hasNavigationGuard() {
  return guards.size > 0;
}
let navigating = false;
export async function navigateSafely(action: () => void): Promise<void> {
  if (navigating) return;
  navigating = true;
  try {
    for (const guard of [...guards]) if (!(await guard())) return;
    action();
  } finally {
    navigating = false;
  }
}
