import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { escapeHtml, renderPatientHtml, type PatientExportData } from './patient-export-html';

const ATTACK = `<script>alert("x")</script> & 'aspas'`;

const data: PatientExportData = {
  sobre: { geradoEm: '2026-03-11T02:30:00.000Z', fusoHorário: 'America/Sao_Paulo', observações: ['Cópia dos seus dados.'] },
  clínica: { nome: `Clínica ${ATTACK}`, cnpj: null },
  cadastro: { nomeCompleto: `Pessoa ${ATTACK}`, dataDeNascimento: '1990-04-05', observações: 'linha 1\nlinha 2' },
  atendimentos: [{
    número: 1,
    valor: { centavos: 15000, formatado: 'R$ 150,00' },
    ficha: [{ pergunta: ATTACK, resposta: ['um', ATTACK] }],
    fotos: [{ arquivo: 'fotos/2026-03-10-limpeza-antes-1.jpg', situação: 'disponível' }],
    arquivoAssinado: 'javascript:alert(1)',
    observações: 'fotos/nao-e-um-link.jpg',
  }],
  seçãoNovaDoFuturo: [],
};

describe('resumo.html', () => {
  const html = renderPatientHtml(data);

  it('não tem script nem recurso externo, e restringe por CSP', () => {
    expect(html).not.toContain('<script');
    expect(html).not.toMatch(/<(img|iframe|link|object|embed|form|video|audio|base)\b/i);
    expect(html).not.toMatch(/\b(src|action)=|url\(|@import|https?:\/\//i);
    const style = html.match(/<style>([\s\S]*?)<\/style>/)![1]!;
    const hash = createHash('sha256').update(style).digest('base64');
    expect(html).toContain(`content="default-src &#39;none&#39;; style-src &#39;sha256-${hash}&#39;; base-uri &#39;none&#39;; form-action &#39;none&#39;"`);
    expect(html).not.toContain('style="');
  });

  it('escapa tudo o que veio dos dados', () => {
    expect(escapeHtml(`<>&"'`)).toBe('&lt;&gt;&amp;&quot;&#39;');
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;aspas&#39;');
    expect(html).toContain(`<title>Dados de Pessoa ${escapeHtml(ATTACK)}</title>`);
  });

  it('só transforma em link os caminhos gerados pela exportação', () => {
    expect(html.match(/<a [^>]*>/g)).toEqual(['<a href="fotos/2026-03-10-limpeza-antes-1.jpg">']);
  });

  it('tem cabeçalho, rótulos legíveis, datas no fuso da clínica e layout para celular e impressão', () => {
    expect(html).toContain('<p>Clínica: Clínica &lt;script&gt;');
    expect(html).toContain('<p>Gerado em 10/03/2026, 23:30</p>');
    expect(html).toContain('<dt>Data de nascimento</dt><dd>05/04/1990</dd>');
    expect(html).toContain('<dt>CNPJ</dt>');
    expect(html).toContain('<dd>R$ 150,00</dd>');
    expect(html).toContain('<h2>Seção nova do futuro</h2>\n<span class="vazio">Nenhum registro.</span>');
    expect(html).toContain('name="viewport"');
    expect(html).toContain('@media print');
    expect(html).toContain('@media (max-width:35rem)');
  });
});
