import { Link } from '@tanstack/react-router';
import { ChevronsUpDown, LogOut, UserRound } from 'lucide-react';
import { themeOptions } from '@/components/AppearancePanel';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { UserAvatar } from '@/components/UserAvatar';
import { useSignOut } from '@/lib/session';
import { setThemePreference, themePreferences, useThemePreference, type ThemePreference } from '@/lib/theme';

/** A pessoa logada, no pé da barra lateral e do menu do celular: abre a conta e o Sair. */
export function ProfileMenu({ name, clinic, photoUrl, onNavigate }: { name: string; clinic: string; photoUrl: string | null | undefined; onNavigate: () => void }) {
  const { signOut, signingOut, error } = useSignOut(onNavigate);
  const theme = useThemePreference();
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
          <DropdownMenuLabel id="theme-menu-label">Tema da tela</DropdownMenuLabel>
          <DropdownMenuRadioGroup aria-labelledby="theme-menu-label" value={theme} onValueChange={(value) => setThemePreference(value as ThemePreference)}>
            {themePreferences.map((value) => {
              const { label, icon: Icon } = themeOptions[value];
              // O menu continua aberto: dá para comparar os temas sem reabrir.
              return <DropdownMenuRadioItem key={value} value={value} onSelect={(event) => event.preventDefault()}><Icon aria-hidden="true" /> {label}</DropdownMenuRadioItem>;
            })}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => { void signOut(); }}><LogOut aria-hidden="true" /> Sair</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
