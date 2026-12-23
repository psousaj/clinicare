import { whatsappUrl } from '@clinicare/config/whatsapp';
import { MessageCircle } from 'lucide-react';
import { useId, type ComponentProps } from 'react';
import { Button } from '@/components/ui/button';
import { phoneProblem } from '@/lib/whatsapp';

/** Abre o WhatsApp da pessoa com a mensagem já pronta (`undefined` enquanto o texto carrega). O envio é sempre dela. */
export function WhatsAppButton({ phone, text, label, ...props }: { phone: string | null | undefined; text: string | undefined; label: string } & Omit<ComponentProps<typeof Button>, 'children' | 'asChild' | 'type'>) {
  const id = useId();
  const problem = phoneProblem(phone);
  const url = text === undefined ? null : whatsappUrl(phone, text);
  if (url) return <Button asChild {...props}><a href={url} target="_blank" rel="noopener noreferrer"><MessageCircle aria-hidden="true" /> {label}</a></Button>;
  return (
    <span className="grid gap-1">
      <Button type="button" {...props} disabled aria-describedby={problem ? id : undefined}><MessageCircle aria-hidden="true" /> {label}</Button>
      {problem && <span id={id} className="text-xs text-muted-foreground">{problem}</span>}
    </span>
  );
}
