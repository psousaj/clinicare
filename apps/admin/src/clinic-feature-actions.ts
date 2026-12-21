import type { ClinicFeature } from './api';

export type ClinicFeatureActions = {
  /** Exceção que muda o acesso hoje: liberar o que o plano não dá ou bloquear o que ele dá. */
  change: 'grant' | 'revoke' | null;
  /** Remover a exceção registrada e voltar a seguir o plano. */
  inherit: boolean;
};

/**
 * Ações da funcionalidade na página da clínica: só as que alteram o acesso efetivo, mais "Herdar do plano" quando há
 * exceção registrada. Exceção vigente que contraria o plano: herdar já desfaz o efeito, então é a única ação. Exceção
 * vencida ou que repete o plano: a linha se comporta como sem exceção, e herdar só limpa o registro.
 */
export function clinicFeatureActions(feature: Pick<ClinicFeature, 'inPlan' | 'override'>): ClinicFeatureActions {
  const override = feature.override;
  const live = override && !override.expired ? override : null;
  if (live && (live.mode === 'grant') !== feature.inPlan) return { change: null, inherit: true };
  return { change: feature.inPlan ? 'revoke' : 'grant', inherit: !!override };
}
