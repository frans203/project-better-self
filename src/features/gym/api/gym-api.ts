import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/shared/lib/supabase'
import { queryKeys } from '@/shared/lib/query-client'
import { getUserId } from '@/shared/lib/user'
import type {
  ExerciseRow,
  PersonalRecordRow,
  WodResultRow,
  WodRow,
  WorkoutKind,
  WorkoutRow,
  WorkoutSetRow,
} from '@/shared/types/database.types'
import type { DayKey } from '@/shared/lib/date'
import { showSnack } from '@/shared/components/ui'
import { newId } from '../store/draft-store'

export type WodResultWithWod = WodResultRow & {
  wods: Pick<WodRow, 'name' | 'scoring' | 'time_cap_min' | 'movements'> | null
}

export interface WorkoutWithSets extends WorkoutRow {
  workout_sets: WorkoutSetRow[]
  /** Presente so quando kind = 'wod'. Normalizado por `wodResultOf`. */
  wod_results?: WodResultWithWod | WodResultWithWod[] | null
}

/**
 * Series validas de um treino, tolerante a linha antiga.
 *
 * Treino de WOD nao tem workout_sets, e o PostgREST devolve o campo ausente
 * em vez de array vazio quando o embed nao casa. Todo consumidor passa por
 * aqui para nunca chamar .filter em undefined.
 */
export function setsOf(w: Pick<WorkoutWithSets, 'workout_sets'>): WorkoutSetRow[] {
  return w.workout_sets ?? []
}

/**
 * O resultado do WOD, venha ele como objeto ou como array.
 *
 * `wod_results.workout_id` e UNIQUE, entao o PostgREST costuma detectar
 * one-to-one e devolver objeto — mas isso mudou entre versoes e volta a ser
 * array dependendo do plano. Normalizar aqui evita a tela quebrar quando o
 * formato troca.
 */
export function wodResultOf(w: WorkoutWithSets): WodResultWithWod | null {
  const r = w.wod_results
  if (!r) return null
  return Array.isArray(r) ? (r[0] ?? null) : r
}

/** Treino de academia = tem serie. Dado gravado antes da 0003 le como 'gym'. */
export function isGymWorkout(w: Pick<WorkoutRow, 'kind'>): boolean {
  return (w.kind ?? 'gym') === 'gym'
}

/**
 * Repeticoes efetivamente feitas num WOD.
 *
 * Existe porque WOD nao tem `workout_sets`: sem isto, uma Cindy de 12 rounds
 * (360 reps) contaria zero no requisito de repeticoes do nivel, e uma semana
 * so de CrossFit apareceria como semana parada.
 *
 * Dois caminhos, porque as duas familias de WOD medem coisas diferentes:
 *
 * - AMRAP / EMOM / rounds: o placar E o volume. `total_reps` ja e coluna
 *   gerada no banco (rounds x reps_per_round + extra), entao e exato.
 * - FOR TIME: o placar e o tempo; o volume e a prescricao do WOD, que esta
 *   em `wods.movements`. Exato para WOD de passagem unica (Angie, Fran,
 *   Murph). Para um "N rounds for time" a prescricao guardada e a de UM
 *   round, entao conta so essa parte — subestima, nunca inventa a mais.
 *
 * Volume em kg deliberadamente NAO sai daqui: WOD e peso corporal, e estimar
 * carga a partir do peso do usuario seria numero fabricado num painel usado
 * para decidir se subiu de nivel.
 */
export function wodRepsOf(result: WodResultWithWod | null): number {
  if (!result) return 0

  const scoring = result.wods?.scoring
  if (scoring === 'for_time' || scoring === 'other') {
    return (result.wods?.movements ?? []).reduce((acc, m) => acc + (m.reps || 0), 0)
  }

  return result.total_reps ?? 0
}

/** Erro do PostgREST em formato util — `code` nem sempre vem preenchido. */
type PgError = { code?: string; message?: string }

/**
 * O banco ainda nao conhece essa coluna?
 *
 * 42703 e o erro do Postgres; PGRST204 e a versao do PostgREST quando o
 * schema cache nao tem o campo. Os dois aparecem enquanto a 0003 nao roda.
 */
export function isMissingColumn(error: PgError, column: string): boolean {
  if (error.code === '42703' || error.code === 'PGRST204') {
    return !error.message || error.message.includes(column)
  }
  return false
}

/** A tabela inteira ainda nao existe (0003 nao rodou). */
export function isMissingTable(error: PgError): boolean {
  return error.code === 'PGRST205' || error.code === '42P01' || error.code === 'PGRST200'
}

export const exercisesQuery = () =>
  queryOptions({
    queryKey: queryKeys.exercises,
    queryFn: async (): Promise<ExerciseRow[]> => {
      const { data, error } = await supabase
        .from('exercises')
        .select('*')
        .eq('user_id', getUserId())
        .order('name')
      if (error) throw error
      return data ?? []
    },
    staleTime: 5 * 60_000,
  })

export const workoutsQuery = (from: DayKey, to: DayKey) =>
  queryOptions({
    queryKey: queryKeys.workoutsRange(from, to),
    queryFn: async (): Promise<WorkoutWithSets[]> => {
      const base = () =>
        supabase
          .from('workouts')
          .select('*, workout_sets(*)')
          .eq('user_id', getUserId())
          .gte('workout_date', from)
          .lte('workout_date', to)
          .order('workout_date', { ascending: false })

      // wod_results vem junto para a lista de sessoes conseguir resumir um WOD
      // sem uma segunda ida ao banco. Treino de academia devolve null.
      const { data, error } = await supabase
        .from('workouts')
        .select('*, workout_sets(*), wod_results(*, wods(name, scoring, time_cap_min, movements))')
        .eq('user_id', getUserId())
        .gte('workout_date', from)
        .lte('workout_date', to)
        .order('workout_date', { ascending: false })

      if (error) {
        /*
          Antes da 0003 rodar, `wod_results` nao existe e o PostgREST recusa o
          embed inteiro (PGRST200) — o que derrubaria academia, home e nivel de
          uma vez. Cair para a consulta sem WOD mantem tudo que ja existia
          funcionando, e o WOD aparece sozinho assim que a migracao rodar.
        */
        if (!isMissingTable(error)) throw error

        const fallback = await base()
        if (fallback.error) throw fallback.error
        return (fallback.data ?? []) as unknown as WorkoutWithSets[]
      }

      return (data ?? []) as unknown as WorkoutWithSets[]
    },
  })

export const personalRecordsQuery = () =>
  queryOptions({
    queryKey: queryKeys.personalRecords,
    queryFn: async (): Promise<PersonalRecordRow[]> => {
      const { data, error } = await supabase
        .from('personal_records')
        .select('*')
        .eq('user_id', getUserId())
        .order('achieved_on', { ascending: false })
      if (error) throw error
      return data ?? []
    },
  })

/** Historico completo de um exercicio, para o grafico de progressao. */
export const exerciseHistoryQuery = (exerciseId: string) =>
  queryOptions({
    queryKey: queryKeys.exerciseHistory(exerciseId),
    queryFn: async () => {
      const { data, error } = await supabase
        .from('workout_sets')
        .select('*, workouts(workout_date)')
        .eq('user_id', getUserId())
        .eq('exercise_id', exerciseId)
        .eq('is_warmup', false)
        .order('created_at', { ascending: true })

      if (error) throw error
      return (data ?? []) as unknown as (WorkoutSetRow & {
        workouts: { workout_date: string } | null
      })[]
    },
    enabled: Boolean(exerciseId),
  })

export function useCreateExercise() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ name, muscleGroup }: { name: string; muscleGroup?: string | null }) => {
      const { data, error } = await supabase
        .from('exercises')
        .insert({ user_id: getUserId(), name: name.trim(), muscle_group: muscleGroup ?? null })
        .select()
        .single()
      if (error) throw error
      return data
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.exercises })
    },
    onError: (e: Error) => showSnack(e.message, 'fail'),
  })
}

export interface SetInput {
  exercise_id: string
  set_index: number
  weight_kg: number
  reps: number
  rpe?: number | null
  is_warmup?: boolean
}

export interface WorkoutInput {
  workout_date: DayKey
  kind?: WorkoutKind
  split?: string | null
  duration_min?: number | null
  rpe?: number | null
  note?: string | null
  sets: SetInput[]
}

/**
 * Garante que todo nome da lista tenha um exercicio no banco, e devolve o
 * mapa nome-normalizado -> id.
 *
 * Os que faltam sao criados em paralelo. Antes isso era um `await` por
 * exercicio dentro de um for, entao um treino com seis exercicios novos
 * custava seis viagens em fila antes de o treino comecar a ser gravado —
 * era boa parte da demora que fazia o modal parecer travado.
 */
export function useResolveExercises() {
  const qc = useQueryClient()

  return async (names: string[], known: Map<string, string>): Promise<Map<string, string>> => {
    const resolved = new Map(known)
    const missing = [...new Set(names.map((n) => n.trim()).filter(Boolean))].filter(
      (n) => !resolved.has(n.toLowerCase()),
    )
    if (missing.length === 0) return resolved

    const created = await Promise.all(
      missing.map(async (name) => {
        const { data, error } = await supabase
          .from('exercises')
          .insert({ user_id: getUserId(), name, muscle_group: null })
          .select()
          .single()
        if (error) throw error
        return data
      }),
    )
    for (const ex of created) resolved.set(ex.name.trim().toLowerCase(), ex.id)

    void qc.invalidateQueries({ queryKey: queryKeys.exercises })
    return resolved
  }
}

/** As series do treino como estao no banco agora, na ordem. */
async function fetchSetRefs(workoutId: string) {
  const { data, error } = await supabase
    .from('workout_sets')
    .select('id, exercise_id')
    .eq('workout_id', workoutId)
    .order('set_index')
  if (error) throw error
  return data ?? []
}

/**
 * Deixa as series do treino iguais a `sets`.
 *
 * Reaproveita as linhas existentes (upsert pelo id) e so depois apaga a sobra.
 * Apagar tudo e reinserir perderia o treino se a rede caisse no meio; aqui uma
 * falha em qualquer ponto deixa serie a mais, nunca a menos, e salvar de novo
 * conserta porque os ids sao relidos do banco a cada tentativa.
 */
async function syncSets(workoutId: string, existingIds: string[], sets: SetInput[]) {
  const rows = sets.map((s, i) => ({
    ...s,
    id: existingIds[i] ?? newId(),
    user_id: getUserId(),
    workout_id: workoutId,
    is_warmup: s.is_warmup ?? false,
  }))
  if (rows.length > 0) {
    const { error } = await supabase.from('workout_sets').upsert(rows)
    if (error) throw error
  }

  const leftover = existingIds.slice(sets.length)
  if (leftover.length > 0) {
    const { error } = await supabase.from('workout_sets').delete().in('id', leftover)
    if (error) throw error
  }
}

interface PrSourceSet {
  id: string
  set_index: number
  weight_kg: number
  reps: number
  e1rm: number
  workouts: { workout_date: string; created_at: string } | null
}

/** O PostgREST corta a resposta em 1000 linhas; historico longo vem em paginas. */
const PAGE = 1000

async function fetchPrSource(exerciseId: string): Promise<PrSourceSet[]> {
  const out: PrSourceSet[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('workout_sets')
      .select('id, set_index, weight_kg, reps, e1rm, workouts(workout_date, created_at)')
      .eq('user_id', getUserId())
      .eq('exercise_id', exerciseId)
      .eq('is_warmup', false)
      .order('id')
      .range(from, from + PAGE - 1)
    if (error) throw error
    const page = (data ?? []) as unknown as PrSourceSet[]
    out.push(...page)
    if (page.length < PAGE) return out
  }
}

/**
 * Refaz os recordes de um exercicio a partir das series.
 *
 * O trigger `detect_pr` so roda em INSERT: corrigir 600 kg para 60 kg deixaria
 * o recorde falso de pe, e subir a carga numa edicao nao geraria recorde. A
 * regra e a mesma do trigger (supera o melhor e1RM ate ali), em ordem de data.
 */
async function rebuildRecords(exerciseId: string) {
  const [source, current] = await Promise.all([
    fetchPrSource(exerciseId),
    supabase
      .from('personal_records')
      .select('*')
      .eq('user_id', getUserId())
      .eq('exercise_id', exerciseId),
  ])
  if (current.error) throw current.error

  const ordered = source
    .flatMap((s) => (s.workouts ? [{ ...s, workout: s.workouts }] : []))
    .sort(
      (a, b) =>
        a.workout.workout_date.localeCompare(b.workout.workout_date) ||
        a.workout.created_at.localeCompare(b.workout.created_at) ||
        a.set_index - b.set_index,
    )

  const stale = new Map((current.data ?? []).map((pr) => [pr.id, pr]))
  const missing = []
  let best = -1
  for (const s of ordered) {
    if (s.e1rm <= best) continue
    best = s.e1rm
    const kept = [...stale.values()].find(
      (pr) =>
        pr.workout_set_id === s.id &&
        pr.e1rm === s.e1rm &&
        pr.weight_kg === s.weight_kg &&
        pr.reps === s.reps &&
        pr.achieved_on === s.workout.workout_date,
    )
    if (kept) {
      stale.delete(kept.id)
      continue
    }
    missing.push({
      user_id: getUserId(),
      exercise_id: exerciseId,
      workout_set_id: s.id,
      achieved_on: s.workout.workout_date,
      weight_kg: s.weight_kg,
      reps: s.reps,
      e1rm: s.e1rm,
    })
  }

  if (missing.length > 0) {
    const { error } = await supabase.from('personal_records').insert(missing)
    if (error) throw error
  }
  if (stale.size > 0) {
    const { error } = await supabase
      .from('personal_records')
      .delete()
      .in('id', [...stale.keys()])
    if (error) throw error
  }
}

/**
 * Cria ou edita um treino de academia.
 *
 * O id vem de quem chama, e tudo aqui pode ser repetido sem duplicar: o app
 * pode morrer entre o banco gravar e a resposta chegar, e o rascunho volta
 * para ser salvo de novo.
 */
export function useSaveWorkout() {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: async ({ id, editing, ...input }: WorkoutInput & { id: string; editing: boolean }) => {
      const { sets, ...workout } = input
      const row = { ...workout, id, user_id: getUserId() }

      let { error } = await supabase.from('workouts').upsert(row)

      /*
        Antes da 0003 rodar a coluna `kind` nao existe, e o PostgREST recusa o
        insert inteiro (42703 / PGRST204) — o que quebrava ate o registro de
        musculacao, que nao tem nada a ver com WOD. Regravar sem o campo mantem
        o fluxo antigo funcionando; a linha nasce 'gym' de qualquer forma assim
        que o DEFAULT existir.
      */
      if (error && isMissingColumn(error, 'kind')) {
        const { kind: _kind, ...withoutKind } = row
        void _kind
        ;({ error } = await supabase.from('workouts').upsert(withoutKind))
      }
      if (error) throw error

      try {
        const before = await fetchSetRefs(id)
        await syncSets(
          id,
          before.map((s) => s.id),
          sets,
        )

        // Treino novo: o trigger do banco ja cuidou dos recordes.
        if (editing || before.length > 0) {
          const touched = new Set([...before, ...sets].map((s) => s.exercise_id))
          await Promise.all([...touched].map(rebuildRecords))
        }
      } catch (e) {
        // Treino novo sem series e lixo. Na edicao nao se apaga nada: o que
        // esta no banco ja existia antes.
        if (!editing) await supabase.from('workouts').delete().eq('id', id)
        throw e
      }
    },

    // Na falha tambem: uma edicao pode ter gravado parte antes de cair.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.workouts })
      void qc.invalidateQueries({ queryKey: queryKeys.habitLogs })
      void qc.invalidateQueries({ queryKey: queryKeys.personalRecords })
      void qc.invalidateQueries({ queryKey: queryKeys.exercises })
    },
    onError: (e: Error) => showSnack(e.message, 'fail'),
  })
}

export function useDeleteWorkout() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('workouts').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.workouts })
      void qc.invalidateQueries({ queryKey: queryKeys.habitLogs })
      void qc.invalidateQueries({ queryKey: queryKeys.personalRecords })
      showSnack('Treino removido', 'info')
    },
    onError: (e: Error) => showSnack(e.message, 'fail'),
  })
}

/** Epley — mesma formula da coluna gerada no banco. */
export function e1rm(weightKg: number, reps: number): number {
  return Math.round(weightKg * (1 + reps / 30) * 100) / 100
}

export function volumeOf(sets: WorkoutSetRow[] | undefined | null): number {
  return (sets ?? [])
    .filter((s) => !s.is_warmup)
    .reduce((acc, s) => acc + s.weight_kg * s.reps, 0)
}

/** Repeticoes validas somadas. Alimenta o requisito de reps do ranking. */
export function repsOf(sets: WorkoutSetRow[] | undefined | null): number {
  return (sets ?? []).filter((s) => !s.is_warmup).reduce((acc, s) => acc + s.reps, 0)
}

/**
 * Agrupa series consecutivas identicas: 4 linhas de 60kg x 10 viram
 * "4 x 10 x 60kg". Base tanto da lista de sessoes quanto do modo bloco do
 * formulario.
 *
 * Consecutivas, nao todas: 3x10 seguidas de 2x8 e depois mais 1x10 no mesmo
 * exercicio sao tres blocos, na ordem em que foram feitos. Agrupar tudo por
 * (peso, reps) embaralharia a ordem de uma piramide.
 */
export interface SetGroup {
  exercise_id: string
  weight_kg: number
  reps: number
  is_warmup: boolean
  count: number
}

export function groupSets(sets: WorkoutSetRow[] | undefined | null): SetGroup[] {
  const ordered = [...(sets ?? [])].sort((a, b) => a.set_index - b.set_index)
  const out: SetGroup[] = []
  for (const s of ordered) {
    const last = out[out.length - 1]
    if (
      last &&
      last.exercise_id === s.exercise_id &&
      last.weight_kg === s.weight_kg &&
      last.reps === s.reps &&
      last.is_warmup === s.is_warmup
    ) {
      last.count++
    } else {
      out.push({
        exercise_id: s.exercise_id,
        weight_kg: s.weight_kg,
        reps: s.reps,
        is_warmup: s.is_warmup,
        count: 1,
      })
    }
  }
  return out
}
