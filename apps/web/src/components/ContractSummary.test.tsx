import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Followup } from '@/lib/schemas';
import { ContractSummary } from './ContractSummary';

vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: { children: ReactNode }) => <a href="#contrato">{children}</a> }));

afterEach(cleanup);

const followup = (status: string, generationError?: string) => ({ id: 'f1', offerName: 'Plano', contracts: [{ id: 'c1', title: 'Contrato', status, generationError }] }) as unknown as Followup;

describe('ContractSummary', () => {
  it('shows why the generation failed next to the badge', () => {
    render(<ContractSummary followups={[followup('failed', 'Falta o CPF do paciente.')]} patientId="p1" />);
    expect(screen.getByText('Falha na geração')).toBeVisible();
    expect(screen.getByText('Falta o CPF do paciente.')).toBeVisible();
  });

  it('shows no reason for a contract that did not fail', () => {
    render(<ContractSummary followups={[followup('generating', 'Falta o CPF do paciente.')]} patientId="p1" />);
    expect(screen.queryByText('Falta o CPF do paciente.')).not.toBeInTheDocument();
  });
});
