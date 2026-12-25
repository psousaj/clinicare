// Dados da clínica que saem no recibo: formatação e a mesma conferência da API (apps/api/src/clinic-profile.ts).
import { formatDigits, formatPhone } from '@/lib/fieldKinds';

export function formatCnpj(value: string) {
  const digits = formatDigits(value).slice(0, 14);
  return digits.replace(/^(\d{2})(\d)/, '$1.$2').replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d)/, '.$1/$2').replace(/(\d{4})(\d)/, '$1-$2');
}

export function isValidCnpj(value: string) {
  const digits = formatDigits(value);
  if (digits.length !== 14 || /^(\d)\1{13}$/.test(digits)) return false;
  const check = (length: number) => {
    const sum = Array.from(digits.slice(0, length), (digit, index) => Number(digit) * (((length - 1 - index) % 8) + 2)).reduce((total, part) => total + part, 0);
    return sum % 11 < 2 ? 0 : 11 - (sum % 11);
  };
  return check(12) === Number(digits[12]) && check(13) === Number(digits[13]);
}

export type ClinicProfileForm = { name: string; cnpj: string; address: string; phone: string };
export function clinicProfileErrors({ name, cnpj, address, phone }: ClinicProfileForm): Partial<Record<keyof ClinicProfileForm, string>> {
  const phoneDigits = formatDigits(phone).length;
  return {
    ...(!name.trim() && { name: 'Informe o nome da clínica.' }),
    ...(!isValidCnpj(cnpj) && { cnpj: cnpj.trim() ? 'CNPJ inválido. Confira os 14 números.' : 'Informe o CNPJ.' }),
    ...(!address.trim() && { address: 'Informe o endereço.' }),
    ...((phoneDigits < 10 || phoneDigits > 11) && { phone: phoneDigits ? 'Telefone incompleto. Use o DDD e o número.' : 'Informe o telefone.' }),
  };
}

const labels = { cnpj: 'CNPJ', address: 'endereço', phone: 'telefone' } as const;
/** O que falta para o recibo identificar a clínica. */
export const missingClinicData = (clinic: { cnpj: string | null; address: string | null; phone: string | null }) =>
  (Object.keys(labels) as Array<keyof typeof labels>).filter((field) => !clinic[field]?.trim()).map((field) => labels[field]);
export { formatPhone };
