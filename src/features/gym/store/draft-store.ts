import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { useAuthStore } from '@/shared/store/auth-store'
import type { WodScoring } from '@/shared/types/database.types'

/** Uma serie individual, no modo detalhado. */
export interface DraftSet {
  uid: string
  weight: string
  reps: string
}

/**
 * Um exercicio do treino.
 *
 * O modo padrao e o bloco: "4 series x 10 reps x 60 kg" num campo so. E como o
 * treino e realmente pensado — a versao antiga pedia uma linha por serie, entao
 * quatro series iguais custavam quatro linhas identicas.
 *
 * `detailed` abre as series individuais, para piramide e drop set. O banco nao
 * muda: os dois modos gravam uma linha por serie em workout_sets, que ja era o
 * modelo. Muda so a autoria.
 */
export interface DraftEntry {
  uid: string
  exerciseName: string
  setCount: string
  reps: string
  weight: string
  isWarmup: boolean
  detailed: boolean
  sets: DraftSet[]
}

export interface WorkoutDraft {
  /**
   * Id da linha em `workouts`, decidido antes de salvar. Se o app morrer no
   * meio do save, salvar de novo cai na mesma linha em vez de duplicar.
   */
  workoutId: string
  date: string
  split: string
  duration: string
  rpe: string
  note: string
  entries: DraftEntry[]
}

export interface DraftMovement {
  uid: string
  name: string
  reps: string
}

export interface WodDraft {
  workoutId: string
  date: string
  pickedName: string
  custom: boolean
  customName: string
  customScoring: WodScoring
  customCap: string
  movements: DraftMovement[]
  rounds: string
  extraReps: string
  timeMin: string
  timeSec: string
  scaled: boolean
  rpe: string
  note: string
}

interface DraftState {
  gym: Record<string, WorkoutDraft>
  wod: Record<string, WodDraft>
  saveGym: (key: string, draft: WorkoutDraft) => void
  saveWod: (key: string, draft: WodDraft) => void
  /** A chave ja separa usuario e treino, entao serve para os dois tipos. */
  clear: (key: string) => void
}

function without<T>(map: Record<string, T>, key: string): Record<string, T> {
  const next = { ...map }
  delete next[key]
  return next
}

/**
 * Rascunhos de treino no localStorage.
 *
 * O iOS mata o app da tela inicial quando precisa de memoria, e o estado do
 * React vai junto. Cada mudanca do formulario e gravada aqui na hora, sem
 * debounce: uma janela de espera seria exatamente o que se perde.
 */
export const useDraftStore = create<DraftState>()(
  persist(
    (set) => ({
      gym: {},
      wod: {},
      saveGym: (key, draft) => set((s) => ({ gym: { ...s.gym, [key]: draft } })),
      saveWod: (key, draft) => set((s) => ({ wod: { ...s.wod, [key]: draft } })),
      clear: (key) => set((s) => ({ gym: without(s.gym, key), wod: without(s.wod, key) })),
    }),
    { name: 'obs-gym-drafts', version: 1 },
  ),
)

/**
 * Chave do rascunho: por usuario (o aparelho pode ser compartilhado) e por
 * treino — editar um treino antigo nao pode atropelar o que esta em andamento.
 */
export function useDraftKey(): (workoutId?: string) => string {
  const userId = useAuthStore((s) => s.session?.user.id) ?? 'anon'
  return (workoutId) => `${userId}:${workoutId ?? 'new'}`
}

/**
 * UUID v4. `crypto.randomUUID` so existe em contexto seguro, e abrir o dev
 * server pelo IP da rede no celular e http; getRandomValues funciona nos dois.
 */
export function newId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-')
}
