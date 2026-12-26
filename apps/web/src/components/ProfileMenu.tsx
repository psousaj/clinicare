import { Link } from '@tanstack/react-router';
import { ChevronsUpDown, LogOut, UserRound } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { UserAvatar } from '@/components/UserAvatar';
import { useSignOut } from '@/lib/session';

/** A pessoa logada, no pé da barra lateral e do menu do celular: abre a conta e o Sair. */
export function ProfileMenu({ name, clinic, photoUrl, onNavigate }: { name: string; clinic: string; photoUrl: string | null | undefined; onNavigate: () => void }) {
  const { signOut, signingOut, error } = useSignOut(onNavigate);
  return (
    <>
      {error && <p role="alert" className="m-0 px-3 pb-2 text-xs text-destructive">{error}</p>}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className="profile-row" aria-label={`${name}, ${clinic}: menu da conta`} disabled={signingOut}>
            <UserAvatar name={name} src={photoUrl} />
            <span className="profile-copy"><strong>{name}</strong><small>{signingOut ? 'Saindo…' : clinic}</small></span>
            <ChevronsUpDown className="profile-chevron" size={15} aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" className="w-(--radix-dropdown-menu-trigger-width)">
          <DropdownMenuItem asChild><Link className="text-inherit no-underline" to="/configuracoes" search={{ tab: 'account' }} onClick={onNavigate}><UserRound aria-hidden="true" /> Minha conta</Link></DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => { void signOut(); }}><LogOut aria-hidden="true" /> Sair</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
