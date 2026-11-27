let authenticated = false;

export default defineNuxtRouteMiddleware(async (to) => {
  if (to.path === '/login' || authenticated) return;

  try {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
    if (res.ok) {
      authenticated = true;
      return;
    }
    if (res.status === 401) {
      return navigateTo({ path: '/login', query: { redirect: to.fullPath } });
    }
  } catch {
    // Hub unreachable: let the page load so its error states handle it
  }
});
