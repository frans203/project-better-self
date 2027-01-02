import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, Plus, Trash2, TrendingUp } from 'lucide-react'
import {
  Modal,
  Button,
  ConfirmDialog,
  Input,
  Textarea,
  Select,
  Badge,
} from '@/shared/components/ui'
import { shiftDay, todayKey, type DayKey } from '@/shared/lib/date'
import { fmtNumber } from '@/shared/lib/utils'
import { useSound } from '@/shared/hooks/use-sound'
import {
  e1rm,
  exercisesQuery,
  groupSets,
  personalRecordsQuery,
  setsOf,
  useResolveExercises,
  useSaveWorkout,
  workoutsQuery,
  type SetInput,
  type WorkoutWithSets,
} from '../api/gym-api'
import {
  newId,
  useDraftKey,
  useDraftStore,
  type DraftEntry,
  type DraftSet,
  type WorkoutDraft,
} from '../store/draft-store'
import { ExerciseCombobox, type ExerciseOption } from './ExerciseCombobox'

const SPLITS = [
  { value: '', label: 'Sem split' },
  { value: 'Push', label: 'Push' },
  { value: 'Pull', label: 'Pull' },
  { value: 'Legs', label: 'Legs' },
  { value: 'Upper', label: 'Upper' },
  { value: 'Lower', label: 'Lower' },
  { value: 'Full body', label: 'Full body' },
  { value: 'Outro', label: 'Outro' },
]

const newEntry = (): DraftEntry => ({
  uid: newId(),
  exerciseName: '',
  setCount: '3',
  reps: '',
  weight: '',
  isWarmup: false,
  detailed: false,
  sets: [],
})

const num = (v: string) => Number(v.replace(',', '.'))

const newDraft = (): WorkoutDraft => ({
  workoutId: newId(),
  date: todayKey(),
  split: '',
  duration: '',
  rpe: '',
  note: '',
  entries: [newEntry()],
})

/** Treino gravado de volta ao formato do formulario. */
function draftFromWorkout(w: WorkoutWithSets, nameById: Map<string, string>): WorkoutDraft {
  const entries: DraftEntry[] = []
  let lastExercise: string | null = null

  for (const g of groupSets(setsOf(w))) {
    const sets = Array.from({ length: g.count }, () => ({
      uid: newId(),
      weight: String(g.weight_kg),
      reps: String(g.reps),
    }))
    const last = entries[entries.length - 1]
    // Mesmo exercicio em sequencia com carga diferente = piramide: um item so,
    // aberto em series.
    if (last && lastExercise === g.exercise_id && last.isWarmup === g.is_warmup) {
      last.sets.push(...sets)
      last.detailed = true
      continue
    }
    lastExercise = g.exercise_id
    entries.push({
      uid: newId(),
      exerciseName: nameById.get(g.exercise_id) ?? '',
      setCount: String(g.count),
      reps: String(g.reps),
      weight: String(g.weight_kg),
      isWarmup: g.is_warmup,
      detailed: false,
      sets,
    })
  }

  return {
    workoutId: w.id,
    date: w.workout_date,
    split: w.split ?? '',
    duration: w.duration_min ? String(w.duration_min) : '',
    rpe: w.rpe ? String(w.rpe) : '',
    note: w.note ?? '',
    entries: entries.length > 0 ? entries : [newEntry()],
  }
}

/** As series que o bloco gera, resolvidas nos dois modos. */
function resolveSets(entry: DraftEntry): { weight: number; reps: number }[] {
  if (entry.detailed) {
    return entry.sets
      .filter((s) => s.weight !== '' && s.reps !== '')
      .map((s) => ({ weight: num(s.weight), reps: Number(s.reps) }))
  }
  const count = Math.max(0, Math.floor(Number(entry.setCount) || 0))
  if (!count || entry.weight === '' || entry.reps === '') return []
  return Array.from({ length: count }, () => ({
    weight: num(entry.weight),
    reps: Number(entry.reps),
  }))
}

export function WorkoutFormModal({
  open,
  onOpenChange,
  editing = null,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Treino a editar. Sem ele, o modal registra um novo. */
  editing?: WorkoutWithSets | null
}) {
  const [saving, setSaving] = useState(false)
  const [confirm, setConfirm] = useState<'exit' | 'discard' | null>(null)
  const clearDraft = useDraftStore((s) => s.clear)
  const draftKey = useDraftKey()(editing?.id)

  /**
   * So o save em andamento segura o fechamento. Fechar com o formulario
   * preenchido nao perde nada: o rascunho fica guardado e volta na proxima
   * abertura.
   */
  const interceptClose = () => {
    if (!saving) return true
    setConfirm('exit')
    return false
  }

  const close = () => {
    setSaving(false)
    onOpenChange(false)
  }

  const discard = () => {
    clearDraft(draftKey)
    close()
  }

  return (
    <>
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        interceptClose={interceptClose}
        busy={saving}
        busyLabel="Salvando treino"
        title={editing ? 'Editar treino' : 'Registrar treino'}
        description="Séries, repetições e carga por exercício. O hábito 'Treino' do dia marca sozinho."
        className="md:max-w-2xl"
        footer={null}
      >
        {/* Form montado so enquanto aberto: o estado nasce do rascunho (ou limpo) a
            cada abertura, sem useEffect resetando campos. */}
        {open && (
          <WorkoutForm
            key={draftKey}
            draftKey={draftKey}
            editing={editing}
            onDone={discard}
            onCancel={close}
            onDiscard={() => setConfirm('discard')}
            onSavingChange={setSaving}
            saving={saving}
          />
        )}
      </Modal>

      <ConfirmDialog
        open={confirm === 'exit'}
        onOpenChange={(next) => !next && setConfirm(null)}
        title="Sair durante o salvamento?"
        description="O treino ainda está sendo gravado. Se algo falhar, o rascunho continua guardado neste aparelho."
        confirmLabel="Sair mesmo assim"
        cancelLabel="Continuar aqui"
        onConfirm={close}
      />

      <ConfirmDialog
        open={confirm === 'discard'}
        onOpenChange={(next) => !next && setConfirm(null)}
        title="Descartar rascunho?"
        description={
          editing
            ? 'As mudanças não salvas serão perdidas. O registro volta ao que estava gravado.'
            : 'O treino que você montou será perdido. Nada foi gravado ainda.'
        }
        confirmLabel="Descartar"
        cancelLabel="Continuar aqui"
        onConfirm={discard}
      />
    </>
  )
}

interface WorkoutFormProps {
  draftKey: string
  editing: WorkoutWithSets | null
  /** Salvou: apaga o rascunho e fecha. */
  onDone: () => void
  onCancel: () => void
  onDiscard: () => void
  onSavingChange: (saving: boolean) => void
  saving: boolean
}

function WorkoutForm({
  draftKey,
  editing,
  onDone,
  onCancel,
  onDiscard,
  onSavingChange,
  saving,
}: WorkoutFormProps) {
  const { data: exercises = [] } = useQuery(exercisesQuery())
  const { data: prs = [] } = useQuery(personalRecordsQuery())
  const save = useSaveWorkout()
  const resolveExercises = useResolveExercises()
  const { playRecord } = useSound()

  // Ultimas sessoes: alimentam o "voce fez X na ultima vez" e a ordem das
  // sugestoes do combobox.
  const to = todayKey()
  const from = useMemo(() => shiftDay(to, -180), [to])
  const { data: recentWorkouts = [] } = useQuery(workoutsQuery(from, to))

  const hasDraft = useDraftStore((s) => draftKey in s.gym)
  const saveDraft = useDraftStore((s) => s.saveGym)

  const [initial] = useState<WorkoutDraft>(
    () =>
      useDraftStore.getState().gym[draftKey] ??
      (editing
        ? draftFromWorkout(editing, new Map(exercises.map((ex) => [ex.id, ex.name])))
        : newDraft()),
  )
  const { workoutId } = initial
  const [date, setDate] = useState<DayKey>(initial.date)
  const [split, setSplit] = useState(initial.split)
  const [duration, setDuration] = useState(initial.duration)
  const [rpe, setRpe] = useState(initial.rpe)
  const [note, setNote] = useState(initial.note)
  const [entries, setEntries] = useState<DraftEntry[]>(initial.entries)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const exerciseByName = useMemo(() => {
    const map = new Map<string, string>()
    for (const ex of exercises) map.set(ex.name.trim().toLowerCase(), ex.id)
    return map
  }, [exercises])

  /** Melhor e1RM ja registrado por exercicio — o numero a bater. */
  const bestByExercise = useMemo(() => {
    const map = new Map<string, number>()
    for (const pr of prs) {
      const current = map.get(pr.exercise_id) ?? 0
      if (pr.e1rm > current) map.set(pr.exercise_id, pr.e1rm)
    }
    return map
  }, [prs])

  /** Ultimo bloco valido de cada exercicio, pra pre-preencher. */
  const lastBlockByExercise = useMemo(() => {
    const map = new Map<string, { weight: number; reps: number; count: number }>()
    const sorted = [...recentWorkouts].sort((a, b) => b.workout_date.localeCompare(a.workout_date))
    for (const workout of sorted) {
      for (const g of groupSets(setsOf(workout))) {
        if (g.is_warmup) continue
        if (!map.has(g.exercise_id)) {
          map.set(g.exercise_id, { weight: g.weight_kg, reps: g.reps, count: g.count })
        }
      }
    }
    return map
  }, [recentWorkouts])

  /** Exercicio usado mais recentemente primeiro; o resto em ordem alfabetica. */
  const options = useMemo<ExerciseOption[]>(() => {
    const lastUsed = new Map<string, string>()
    for (const w of recentWorkouts) {
      for (const s of setsOf(w)) {
        const prev = lastUsed.get(s.exercise_id)
        if (!prev || w.workout_date > prev) lastUsed.set(s.exercise_id, w.workout_date)
      }
    }
    return [...exercises]
      .map((ex) => ({ id: ex.id, name: ex.name, used: lastUsed.get(ex.id) ?? '' }))
      .sort((a, b) =>
        b.used === a.used ? a.name.localeCompare(b.name, 'pt') : b.used.localeCompare(a.used),
      )
      .map(({ id, name }) => ({ id, name }))
  }, [exercises, recentWorkouts])

  const patch = (entryUid: string, next: Partial<DraftEntry>) =>
    setEntries((prev) => prev.map((e) => (e.uid === entryUid ? { ...e, ...next } : e)))

  const markDirty = () => setDirty(true)

  // So grava depois da primeira mudanca: abrir e fechar nao cria rascunho.
  useEffect(() => {
    if (!dirty) return
    saveDraft(draftKey, { workoutId, date, split, duration, rpe, note, entries })
  }, [dirty, saveDraft, draftKey, workoutId, date, split, duration, rpe, note, entries])

  const onExercisePicked = (entryUid: string, name: string) => {
    markDirty()
    const exId = exerciseByName.get(name.trim().toLowerCase())
    const last = exId ? lastBlockByExercise.get(exId) : undefined
    patch(entryUid, {
      exerciseName: name,
      // Pre-preenche com a ultima sessao: o alvo aparece antes de levantar.
      ...(last
        ? { weight: String(last.weight), reps: String(last.reps), setCount: String(last.count) }
        : {}),
    })
  }

  /** Bloco <-> series individuais, sem perder o que ja foi digitado. */
  const toggleDetailed = (entry: DraftEntry) => {
    markDirty()
    if (entry.detailed) {
      const first = entry.sets[0]
      patch(entry.uid, {
        detailed: false,
        setCount: String(Math.max(1, entry.sets.length)),
        weight: first?.weight ?? entry.weight,
        reps: first?.reps ?? entry.reps,
      })
      return
    }
    const count = Math.max(1, Math.floor(Number(entry.setCount) || 1))
    patch(entry.uid, {
      detailed: true,
      sets: Array.from({ length: count }, () => ({
        uid: newId(),
        weight: entry.weight,
        reps: entry.reps,
      })),
    })
  }

  const patchSet = (entryUid: string, setUid: string, next: Partial<DraftSet>) => {
    markDirty()
    setEntries((prev) =>
      prev.map((e) =>
        e.uid === entryUid
          ? { ...e, sets: e.sets.map((s) => (s.uid === setUid ? { ...s, ...next } : s)) }
          : e,
      ),
    )
  }

  /*
    Aviso do navegador so com save em voo. Rascunho nao precisa de aviso: ja
    esta no aparelho.
  */
  useEffect(() => {
    if (!saving) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [saving])

  const submit = async () => {
    const valid = entries
      .map((e) => ({ entry: e, sets: resolveSets(e) }))
      .filter((x) => x.entry.exerciseName.trim() && x.sets.length > 0)

    if (valid.length === 0) {
      setError('Adicione ao menos um exercício com séries, repetições e carga.')
      return
    }

    setError(null)
    onSavingChange(true)
    try {
      // Exercicio novo e criado na hora — digitar o nome basta. Os que faltam
      // vao em paralelo, nao um await por vez.
      const resolved = await resolveExercises(
        valid.map((x) => x.entry.exerciseName),
        exerciseByName,
      )

      const payload: SetInput[] = []
      for (const { entry, sets } of valid) {
        const exerciseId = resolved.get(entry.exerciseName.trim().toLowerCase())
        if (!exerciseId) continue
        for (const s of sets) {
          payload.push({
            exercise_id: exerciseId,
            set_index: payload.length + 1,
            weight_kg: s.weight,
            reps: s.reps,
            is_warmup: entry.isWarmup,
          })
        }
      }

      const beatsRecord = payload.some((s) => {
        if (s.is_warmup) return false
        const best = bestByExercise.get(s.exercise_id) ?? 0
        return e1rm(s.weight_kg, s.reps) > best
      })

      await save.mutateAsync({
        id: workoutId,
        editing: Boolean(editing),
        workout_date: date,
        kind: 'gym',
        split: split || null,
        duration_min: duration ? Number(duration) : null,
        rpe: rpe ? Number(rpe) : null,
        note: note.trim() || null,
        sets: payload,
      })

      if (beatsRecord) playRecord()
      onDone()
    } catch {
      // O erro ja virou snackbar no onError da mutation. Aqui so devolvemos o
      // form ao estado editavel, para o overlay nao ficar travado na tela.
      onSavingChange(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3">
        <Input
          label="Data"
          type="date"
          value={date}
          max={todayKey()}
          onChange={(e) => {
            markDirty()
            setDate(e.target.value)
          }}
        />
        <Select
          label="Split"
          options={SPLITS}
          value={split}
          onChange={(e) => {
            markDirty()
            setSplit(e.target.value)
          }}
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Input
          label="Duração"
          floating
          type="number"
          inputMode="numeric"
          min={0}
          suffix="min"
          placeholder="60"
          value={duration}
          onChange={(e) => {
            markDirty()
            setDuration(e.target.value)
          }}
        />
        <Input
          label="RPE geral"
          floating
          type="number"
          inputMode="numeric"
          min={1}
          max={10}
          placeholder="7"
          value={rpe}
          onChange={(e) => {
            markDirty()
            setRpe(e.target.value)
          }}
          hint="1 a 10"
        />
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[10px] uppercase tracking-[0.18em] text-text-secondary">
            Exercícios
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              markDirty()
              setEntries((p) => [...p, newEntry()])
            }}
          >
            <Plus />
            Exercício
          </Button>
        </div>

        <div className="flex flex-col gap-2">
          {entries.map((entry, i) => {
            const exId = exerciseByName.get(entry.exerciseName.trim().toLowerCase())
            const best = exId ? bestByExercise.get(exId) : undefined
            const sets = resolveSets(entry)
            const topSet = sets.reduce(
              (acc, s) => (e1rm(s.weight, s.reps) > e1rm(acc.weight, acc.reps) ? s : acc),
              sets[0] ?? { weight: 0, reps: 0 },
            )
            const current = sets.length > 0 ? e1rm(topSet.weight, topSet.reps) : null
            const isPr = Boolean(current && best !== undefined && current > best && !entry.isWarmup)

            return (
              <div key={entry.uid} className="border border-border-default bg-bg-base/60 p-3">
                <div className="mb-2 flex items-start gap-2">
                  <span className="mt-3 w-5 shrink-0 text-[10px] text-text-muted">#{i + 1}</span>
                  <ExerciseCombobox
                    className="min-w-0 flex-1"
                    value={entry.exerciseName}
                    onChange={(name) => onExercisePicked(entry.uid, name)}
                    options={options}
                  />
                  {entries.length > 1 && (
                    <button
                      onClick={() => {
                        markDirty()
                        setEntries((p) => p.filter((x) => x.uid !== entry.uid))
                      }}
                      aria-label={`Remover exercício ${i + 1}`}
                      className="mt-2 shrink-0 cursor-pointer p-2 text-text-muted transition-colors hover:text-fail"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  )}
                </div>

                {entry.detailed ? (
                  <div className="flex flex-col gap-2 pl-7">
                    {entry.sets.map((s, si) => (
                      <div key={s.uid} className="flex items-center gap-2">
                        <span className="w-6 shrink-0 text-[10px] text-text-muted">#{si + 1}</span>
                        <Input
                          wrapperClassName="flex-1"
                          label="Carga"
                          floating
                          suffix="kg"
                          type="number"
                          inputMode="decimal"
                          step="0.5"
                          min={0}
                          placeholder="0"
                          value={s.weight}
                          onChange={(e) => patchSet(entry.uid, s.uid, { weight: e.target.value })}
                          className="text-sm"
                        />
                        <span className="text-text-muted">x</span>
                        <Input
                          wrapperClassName="flex-1"
                          label="Reps"
                          floating
                          type="number"
                          inputMode="numeric"
                          min={1}
                          placeholder="0"
                          value={s.reps}
                          onChange={(e) => patchSet(entry.uid, s.uid, { reps: e.target.value })}
                          className="text-sm"
                        />
                        {entry.sets.length > 1 && (
                          <button
                            onClick={() => {
                              markDirty()
                              patch(entry.uid, {
                                sets: entry.sets.filter((x) => x.uid !== s.uid),
                              })
                            }}
                            aria-label={`Remover série ${si + 1}`}
                            className="shrink-0 cursor-pointer p-1.5 text-text-muted transition-colors hover:text-fail"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        )}
                      </div>
                    ))}
                    <Button
                      variant="ghost"
                      size="sm"
                      className="self-start"
                      onClick={() => {
                        markDirty()
                        const last = entry.sets[entry.sets.length - 1]
                        patch(entry.uid, {
                          sets: [
                            ...entry.sets,
                            { uid: newId(), weight: last?.weight ?? '', reps: last?.reps ?? '' },
                          ],
                        })
                      }}
                    >
                      <Plus />
                      Série
                    </Button>
                  </div>
                ) : (
                  <div className="grid grid-cols-3 gap-2 pl-7">
                    <Input
                      label="Séries"
                      floating
                      type="number"
                      inputMode="numeric"
                      min={1}
                      placeholder="4"
                      value={entry.setCount}
                      onChange={(e) => {
                        markDirty()
                        patch(entry.uid, { setCount: e.target.value })
                      }}
                      className="text-sm"
                    />
                    <Input
                      label="Reps"
                      floating
                      type="number"
                      inputMode="numeric"
                      min={1}
                      placeholder="10"
                      value={entry.reps}
                      onChange={(e) => {
                        markDirty()
                        patch(entry.uid, { reps: e.target.value })
                      }}
                      className="text-sm"
                    />
                    <Input
                      label="Carga"
                      floating
                      suffix="kg"
                      type="number"
                      inputMode="decimal"
                      step="0.5"
                      min={0}
                      placeholder="60"
                      value={entry.weight}
                      onChange={(e) => {
                        markDirty()
                        patch(entry.uid, { weight: e.target.value })
                      }}
                      className="text-sm"
                    />
                  </div>
                )}

                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 pl-7">
                  <button
                    onClick={() => toggleDetailed(entry)}
                    className="flex cursor-pointer items-center gap-1 text-[10px] uppercase tracking-[0.12em] text-text-muted transition-colors hover:text-white"
                  >
                    {entry.detailed ? (
                      <ChevronDown className="size-3" />
                    ) : (
                      <ChevronRight className="size-3" />
                    )}
                    {entry.detailed ? 'Bloco único' : 'Detalhar'}
                  </button>

                  <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[10px] text-text-muted">
                    <input
                      type="checkbox"
                      checked={entry.isWarmup}
                      onChange={(e) => {
                        markDirty()
                        patch(entry.uid, { isWarmup: e.target.checked })
                      }}
                      className="size-3.5 accent-white"
                    />
                    Aquecimento
                  </label>

                  {best !== undefined && (
                    <span className="text-[10px] text-text-muted">
                      Melhor: {fmtNumber(best, 1)} kg e1RM
                    </span>
                  )}
                  {isPr && (
                    <Badge tone="ok">
                      <TrendingUp className="size-3" />
                      Novo recorde
                    </Badge>
                  )}
                  {sets.length > 0 && (
                    <span className="text-[10px] text-text-muted">
                      {sets.length} {sets.length === 1 ? 'série' : 'séries'}
                    </span>
                  )}
                </div>
              </div>
            )
          })}
        </div>

        {error && (
          <p role="alert" className="mt-2 text-[10px] text-fail">
            {error}
          </p>
        )}
      </div>

      <Textarea
        label="Nota"
        placeholder="Como foi o treino."
        value={note}
        onChange={(e) => {
          markDirty()
          setNote(e.target.value)
        }}
      />

      <p className="text-[10px] text-text-muted">
        {hasDraft
          ? 'Rascunho guardado neste aparelho. Pode fechar e continuar depois.'
          : 'O que você preencher fica guardado neste aparelho até salvar.'}
      </p>

      <div className="flex flex-wrap justify-end gap-2">
        {hasDraft && (
          <Button
            variant="ghost"
            size="sm"
            className="mr-auto"
            onClick={onDiscard}
            disabled={saving}
          >
            Descartar
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={saving}>
          Fechar
        </Button>
        <Button variant="solid" size="sm" onClick={submit} disabled={saving || save.isPending}>
          {saving ? 'Salvando' : 'Salvar treino'}
        </Button>
      </div>
    </div>
  )
}
