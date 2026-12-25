// First: it sets the order of the CSS layers that every other stylesheet uses.
import './styles/index.css';
import { StrictMode } from 'react';
import ReactDOM from 'react-dom/client';
import { RouterProvider, createRouter } from '@tanstack/react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { routeTree } from './routeTree.gen';
import { RouteError, RouteNotFound, reloadForNewBuild } from './lib/route-error';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});
const router = createRouter({
  routeTree,
  // Render inside the layout: one broken page keeps the sidebar working.
  defaultErrorComponent: RouteError,
  defaultNotFoundComponent: RouteNotFound,
});

/* After an update, an open tab can ask for page files the new build
 * replaced. Reload once to pick up the new build; if that doesn't help, the
 * error reaches RouteError instead of looping. */
window.addEventListener('vite:preloadError', (event) => {
  if (reloadForNewBuild()) event.preventDefault();
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>
);
