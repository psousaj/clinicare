# Bloqueios e encaixes na agenda

- **Status:** Aceito. Entregue na 2.1 na API; a tela vem depois.
- **Data:** 2026-12-24.

## Contexto

A agenda aceitava qualquer sobreposição, sem avisar, e não havia como reservar um horário sem paciente (almoço, curso, feriado).

## Decisão

**Bloqueio** é um título (cifrado), um profissional ou a clínica toda, um intervalo de dias civis, os dias da semana (opcionais) e dois minutos do dia, no fuso da clínica. Sem dias da semana vale em cada dia do intervalo; com eles pode não ter fim. As ocorrências são calculadas na leitura (`schedule-block-occurrences.ts`), nunca gravadas.

**Conflito** é a sobreposição com um bloqueio da clínica ou do profissional, ou com outro agendamento em aberto (`planned`, `rescheduled`) do mesmo profissional; os sem profissional são comparados entre si e só o bloqueio da clínica os alcança. Terminar às 10h e começar às 10h não é conflito. Atendimento já confirmado, cancelado ou com falta não ocupa.

**Avisa e permite.** Sem `fitIn`, 409 `SCHEDULE_BLOCKED` ou `SCHEDULE_OVERLAP`; com `fitIn: true`, grava marcado como encaixe. Em horário livre a marca é sempre falsa. A recusa diz o título do bloqueio ou o horário ocupado, nunca de quem é.

**Só confere o que muda de horário.** Criar, remarcar (início ou fim) e trocar o profissional conferem; editar o resto não, e por isso os sobrepostos anteriores continuam abrindo e sendo concluídos. Registrar atendimento também não confere.

**Trava da agenda primeiro.** Criar e remarcar agendamento, e criar, mudar e apagar bloqueio tomam `schedule:${tenantId}`. A ordem é agenda, paciente, acompanhamento; quem não muda horário não a toma.

**Bloqueio não mexe em agendamento.** Criar ou mudar um responde com os agendamentos em aberto, ainda por terminar, que caem nele, para a clínica avisar as pessoas.

**Quem saiu da equipe** mantém os bloqueios, que seguem valendo para os agendamentos que ainda estiverem no nome dele e podem ser apagados. Ter bloqueio conta como histórico: a pessoa é desativada, não removida.

## Consequências

- Uma integração ou tela que criava agendamentos sobrepostos passa a receber 409 até enviar `fitIn`.
- Todas as criações e remarcações de uma clínica entram em fila; no volume de uma agenda não se nota.

## Fora

Exceção em uma data de bloqueio repetido, horário de funcionamento, agenda por sala, agendamento online.
