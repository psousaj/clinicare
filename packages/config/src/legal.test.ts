import { describe, expect, it } from 'bun:test';
import {
  clinicIdentificationText, consentText, isLegalVersion, LEGAL_COMPANY, LEGAL_VERSION, LEGAL_VERSIONS, legalPendencies,
  PRIVACY_POLICY, privacyPath, privacyPolicy, TERMS_OF_USE,
} from './legal';

const textOf = (document: typeof PRIVACY_POLICY) => [
  document.title, document.introduction,
  ...document.sections.flatMap((section) => [section.heading, ...(section.paragraphs ?? []), ...(section.items ?? [])]),
].join('\n');

describe('textos legais', () => {
  it('não tem dado provisório; falta só a revisão jurídica da versão 2026-12-27', () => {
    expect(legalPendencies()).toEqual(['revisão jurídica dos textos']);
  });

  // Portão do fechamento da versão: `bun run legal:check`.
  it.skipIf(!process.env.REQUIRE_LEGAL_COMPLETE)('não tem pendência para publicar', () => {
    expect(legalPendencies()).toEqual([]);
  });

  it('todo dado provisório sai rotulado nos textos, e a empresa sai com o CNPJ real', () => {
    const text = `${textOf(PRIVACY_POLICY)}\n${textOf(TERMS_OF_USE)}`;
    const pending = Object.values(LEGAL_COMPANY).filter((value) => value.includes('[PROVISÓRIO]'));
    for (const value of pending) expect(value).toEndWith(' [PROVISÓRIO]');
    expect((text.match(/\[PROVISÓRIO\]/g) ?? []).length).toBe(pending.reduce((total, value) => total + text.split(value).length - 1, 0));
    for (const document of [PRIVACY_POLICY, TERMS_OF_USE]) expect(textOf(document)).toContain('fornecido por Clinicare Gestão de Clínicas, CNPJ 62.424.617/0001-91');
  });

  it('identifica a clínica controladora só com o que o cadastro tem', () => {
    const complete = { name: 'Clínica Bela', cnpj: '11222333000181', address: 'Rua das Flores, 120', phone: '88999990000' };
    expect(clinicIdentificationText(complete)).toBe('Clínica Bela, CNPJ 11.222.333/0001-81, endereço: Rua das Flores, 120, telefone (88) 99999-0000');
    expect(clinicIdentificationText({ name: 'Clínica Bela' })).toBe('Clínica Bela');
    expect(textOf(privacyPolicy(complete))).toContain('é a clínica que atende você: Clínica Bela, CNPJ 11.222.333/0001-81');
    const bare = textOf(privacyPolicy({ name: 'Clínica Bela' }));
    expect(bare).toContain('é a clínica que atende você: Clínica Bela.');
    expect(bare).not.toContain('CNPJ 11');
    expect(bare).not.toContain('undefined');
    expect(privacyPath('estudio-aurora')).toBe('/privacidade?clinica=estudio-aurora');
    expect(privacyPath()).toBe('/privacidade');
  });

  it('só reconhece versão publicada, e os documentos levam a vigente', () => {
    expect(LEGAL_VERSIONS).toContain(LEGAL_VERSION as (typeof LEGAL_VERSIONS)[number]);
    expect([PRIVACY_POLICY.version, TERMS_OF_USE.version]).toEqual([LEGAL_VERSION, LEGAL_VERSION]);
    expect(isLegalVersion(LEGAL_VERSION)).toBe(true);
    for (const value of ['2000-01-01', '', undefined, null, 1, true]) expect(isLegalVersion(value)).toBe(false);
  });

  it('diz de onde saem as mensagens de WhatsApp e o que a Meta recebe (ADR 0028)', () => {
    const text = textOf(PRIVACY_POLICY);
    expect(text).toContain('saem do número da própria clínica');
    expect(text).toContain('automaticamente pelo sistema');
    expect(text).toContain('O conteúdo das conversas não é guardado no Clínicare.');
    expect(text).toContain('WhatsApp (Meta): entrega as mensagens enviadas pela clínica e, para isso, recebe o número de telefone e o texto de cada uma.');
    expect(text).not.toContain('do aparelho dela');
  });

  it('cita a identificação do paciente usada nos contratos, e que ela é guardada cifrada', () => {
    expect(LEGAL_VERSION).toBe('2026-12-27');
    const text = textOf(PRIVACY_POLICY);
    expect(text).toContain('RG, endereço, estado civil e profissão do paciente, quando informados: servem para identificá-lo nos contratos.');
    expect(text).toContain('Telefone, e-mail, CPF, RG, endereço, estado civil, profissão, observações, respostas de anamnese');
    // A versão anterior continua reconhecida nos consentimentos já gravados.
    expect(isLegalVersion('2026-12-26')).toBe(true);
  });

  // As fontes são do próprio sistema: nenhuma tela chama o Google.
  it('não cita o Google entre os fornecedores', () => {
    expect(textOf(PRIVACY_POLICY)).not.toContain('Google');
  });

  it('a saída de uma clínica tem a mesma regra na política e nos termos (ADR 0027)', () => {
    for (const document of [PRIVACY_POLICY, TERMS_OF_USE]) {
      const text = textOf(document);
      expect(text).toContain('depois de pelo menos 60 dias e da confirmação do recebimento, apagamos os dados e os arquivos');
      expect(text).toContain(`Cópias de segurança são eliminadas em até ${LEGAL_COMPANY.backupRetention}.`);
      expect(text).toContain('Clínica sem pacientes nem contatos cadastrados pode ser apagada depois dos 60 dias sem essa cópia e essa confirmação.');
      expect(text).toContain('Guardamos apenas o registro do encerramento, sem dados de pacientes, e o endereço do site que a clínica publicou, que fica reservado e não volta a ser usado.');
      expect(text).toContain('prontuário');
    }
    expect(textOf(TERMS_OF_USE)).toContain('pode pedir para voltar');
    expect(textOf(TERMS_OF_USE)).toContain('guardar a cópia recebida');
    // Nada promete guardar os dados depois da saída.
    expect(textOf(PRIVACY_POLICY)).not.toContain('pelo tempo que a lei');
  });

  it('cada consentimento nomeia a clínica', () => {
    for (const context of ['site', 'anamnesis', 'appointment_confirmation', 'quote'] as const) {
      expect(consentText(context, 'Clínica Bela')).toContain('Autorizo Clínica Bela a ');
      expect(consentText(context, '  ')).toContain('Autorizo a clínica a ');
    }
    expect(consentText('anamnesis', 'Bela')).toContain('saúde');
    // O rascunho é salvo antes do envio: o consentimento tem de alcançá-lo.
    expect(consentText('anamnesis', 'Bela')).toContain('inclusive o que eu preencher antes de enviar');
  });
});
