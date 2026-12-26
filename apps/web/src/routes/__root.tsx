import { createRootRoute, Outlet, useMatches } from '@tanstack/react-router';
import { Toaster } from 'sonner';
import { PageLoadingIndicator } from '@/components/PageLoadingIndicator';

export const Route = createRootRoute({
  component: () => (
    <>
      <PageLoadingIndicator />
      <Outlet />
      <Notices />
    </>
  ),
});

/** No canto de cima, menos nas telas com ações fixas ali: nelas vai para baixo, acima do atalho do celular. */
function Notices() {
  const bottom = useMatches({ select: (matches) => matches.some(({ staticData }) => staticData.noticesAtBottom) });
  return <Toaster position={bottom ? 'bottom-right' : 'top-right'} offset={bottom ? { bottom: 88 } : undefined} mobileOffset={bottom ? { bottom: 88 } : undefined} richColors />;
}
