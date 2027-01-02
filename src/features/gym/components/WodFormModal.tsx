import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Plus, Trash2 } from 'lucide-react'
import {
  Modal,
  Button,
  ConfirmDialog,
  Input,
  Textarea,
  Select,
  Badge,
} from '@/shared/components/ui'
import { todayKey, type DayKey } from '@/shared/lib/date'
import { fmtInt, cn } from '@/shared/lib/utils'
import {
  SCORING_LABEL,
  SCORING_SHORT,
  WOD_PRESETS,
  repsPerRoundOf,
  scoresByRounds,
  type WodPreset,
} from '@/shared/constants/wods'
import type { WodMovement, WodRow, WodScoring } from '@/shared/types/database.types'
import { wodResultOf, type WorkoutWithSets } from '../api/gym-api'
import { useResolveWod, useSaveWodWorkout, wodsQuery } from '../api/wod-api'
import {
  newId,
  useDraftKey,
  useDraftStore,
  type DraftMovement,
  type WodDraft,
} from '../store/draft-store'

const SCORING_OPTIONS = (Object.keys(SCORING_LABEL) as WodScoring[]).map((v) => ({
  value: v,
  label: SCORING_LABEL[v],
}))

/**
 * A definicao escolhida, venha ela do catalogo, do banco ou do formulario de
 * WOD novo. Uniformizar aqui evita tres caminhos diferentes ate o insert.
 */
interface Chosen {
  name: string
  scoring: WodScoring
  timeCapMin: number | null
  repsPerRound: number | null
  movements: WodMovement[]
  description: string | null
  isBenchmark: boolean
}

const fromPreset = (p: WodPreset): Chosen => ({
  name: p.name,
  scoring: p.scoring,
  timeCapMin: p.timeCapMin,
  repsPerRound: p.repsPerRound,
  movements: p.movements,
  description: p.description,
  isBenchmark: true,
})

const fromRow = (w: WodRow): Chosen => ({
  name: w.name,
  scoring: w.scoring,
  timeCapMin: w.time_cap_min,
  repsPerRound: w.reps_per_round,
  movements: w.movements ?? [],
  description: w.description,
  isBenchmark: w.is_benchmark,
})

const str = (v: number | null | undefined) => (v === null || v === undefined ? '' : String(v))

/** Formulario em branco, ou preenchido com o WOD gravado. */
function initialDraft(w: WorkoutWithSets | null): WodDraft {
  const result = w ? wodResultOf(w) : null
  const sec = result?.duration_sec ?? null
  return {
    workoutId: w?.id ?? newId(),
    date: w?.workout_date ?? todayKey(),
    // Cindy sai selecionada: e o benchmark mais comum e evita abrir num estado vazio.
    pickedName: result?.wods?.name ?? w?.split ?? WOD_PRESETS[0].name,
    custom: false,
    customName: '',
    customScoring: 'amrap',
    customCap: '',
    movements: [{ uid: newId(), name: '', reps: '' }],
    rounds: str(result?.rounds),
    extraReps: str(result?.extra_reps),
    timeMin: sec === null ? '' : String(Math.floor(sec / 60)),
    timeSec: sec === null ? '' : String(sec % 60),
    scaled: result?.scaled ?? false,
    rpe: str(w?.rpe),
    note: w?.note ?? '',
  }
}

export function WodFormModal({
  open,
  onOpenChange,
  editing = null,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** WOD a editar. Sem ele, o modal registra um novo. */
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
        busyLabel="Salvando WOD"
        title={editing ? 'Editar WOD' : 'Registrar WOD'}
        description="CrossFit. O hábito 'Treino' do dia marca sozinho, igual à musculação."
        className="md:max-w-2xl"
        footer={null}
      >
        {open && (
          <WodForm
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
        description="O WOD ainda está sendo gravado. Se algo falhar, o rascunho continua guardado neste aparelho."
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
            : 'O resultado que você digitou será perdido. Nada foi gravado ainda.'
        }
        confirmLabel="Descartar"
        cancelLabel="Continuar aqui"
        onConfirm={discard}
      />
    </>
  )
}

interface WodFormProps {
  draftKey: string
  editing: WorkoutWithSets | null
  /** Salvou: apaga o rascunho e fecha. */
  onDone: () => void
  onCancel: () => void
  onDiscard: () => void
  onSavingChange: (saving: boolean) => void
  saving: boolean
}

function WodForm({
  draftKey,
  editing,
  onDone,
  onCancel,
  onDiscard,
  onSavingChange,
  saving,
}: WodFormProps) {
  const { data: savedWods = [] } = useQuery(wodsQuery())
  const resolveWod = useResolveWod()
  const save = useSaveWodWorkout()

  const hasDraft = useDraftStore((s) => draftKey in s.wod)
  const saveDraft = useDraftStore((s) => s.saveWod)

  const [initial] = useState<WodDraft>(
    () => useDraftStore.getState().wod[draftKey] ?? initialDraft(editing),
  )
  const { workoutId } = initial
  const [date, setDate] = useState<DayKey>(initial.date)
  const [pickedName, setPickedName] = useState(initial.pickedName)
  const [custom, setCustom] = useState(initial.custom)

  // Definicao de WOD novo
  const [customName, setCustomName] = useState(initial.customName)
  const [customScoring, setCustomScoring] = useState<WodScoring>(initial.customScoring)
  const [customCap, setCustomCap] = useState(initial.customCap)
  const [movements, setMovements] = useState<DraftMovement[]>(initial.movements)

  // Resultado
  const [rounds, setRounds] = useState(initial.rounds)
  const [extraReps, setExtraReps] = useState(initial.extraReps)
  const [timeMin, setTimeMin] = useState(initial.timeMin)
  const [timeSec, setTimeSec] = useState(initial.timeSec)
  const [scaled, setScaled] = useState(initial.scaled)
  const [rpe, setRpe] = useState(initial.rpe)
  const [note, setNote] = useState(initial.note)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const markDirty = () => setDirty(true)

  const draft = useMemo<WodDraft>(
    () => ({
      workoutId,
      date,
      pickedName,
      custom,
      customName,
      customScoring,
      customCap,
      movements,
      rounds,
      extraReps,
      timeMin,
      timeSec,
      scaled,
      rpe,
      note,
    }),
    [
      workoutId,
      date,
      pickedName,
      custom,
      customName,
      customScoring,
      customCap,
      movements,
      rounds,
      extraReps,
      timeMin,
      timeSec,
      scaled,
      rpe,
      note,
    ],
  )

  // So grava depois da primeira mudanca: abrir e fechar nao cria rascunho.
  useEffect(() => {
    if (dirty) saveDraft(draftKey, draft)
  }, [dirty, saveDraft, draftKey, draft])

  /**
   * Catalogo + o que ja esta no banco, sem duplicar.
   * Benchmark ja registrado aparece uma vez so, na versao do banco.
   */
  const catalog = useMemo<Chosen[]>(() => {
    const out = savedWods.map(fromRow)
    const seen = new Set(out.map((w) => w.name.trim().toLowerCase()))
    for (const p of WOD_PRESETS) {
      if (!seen.has(p.name.trim().toLowerCase())) out.push(fromPreset(p))
    }
    return out
  }, [savedWods])

  const customMovements = useMemo<WodMovement[]>(
    () =>
      movements
        .filter((m) => m.name.trim() && Number(m.reps) > 0)
        .map((m) => ({ name: m.name.trim(), reps: Number(m.reps) })),
    [movements],
  )

  const chosen = useMemo<Chosen | null>(() => {
    if (custom) {
      if (!customName.trim()) return null
      const perRound = repsPerRoundOf(customMovements)
      return {
        name: customName.trim(),
        scoring: customScoring,
        timeCapMin: customCap ? Number(customCap) : null,
        repsPerRound: scoresByRounds(customScoring) && perRound > 0 ? perRound : null,
        movements: customMovements,
        description: null,
        isBenchmark: false,
      }
    }
    return catalog.find((w) => w.name === pickedName) ?? null
  }, [custom, customName, customScoring, customCap, customMovements, catalog, pickedName])

  const byRounds = chosen ? scoresByRounds(chosen.scoring) : true

  /*
    Editar o placar nao pode trazer a definicao atual do WOD junto: enquanto o
    WOD for o mesmo, vale o reps_per_round copiado no dia do registro.
  */
  const saved = editing ? wodResultOf(editing) : null
  const repsPerRound =
    saved && !custom && chosen?.name === saved.wods?.name
      ? saved.reps_per_round
      : (chosen?.repsPerRound ?? null)

  /** Placar em reps — o mesmo numero que a coluna gerada vai calcular. */
  const totalReps =
    byRounds && repsPerRound
      ? (Number(rounds) || 0) * repsPerRound + (Number(extraReps) || 0)
      : null

  const durationSec = byRounds
    ? null
    : (Number(timeMin) || 0) * 60 + (Number(timeSec) || 0) || null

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
    if (!chosen) {
      setError('Escolha um WOD ou dê um nome ao novo.')
      return
    }
    if (custom && customMovements.length === 0) {
      setError('Adicione ao menos um movimento com repetições.')
      return
    }
    if (byRounds && !rounds && !extraReps) {
      setError('Informe quantos rounds você completou.')
      return
    }
    if (!byRounds && !durationSec) {
      setError('Informe o tempo total.')
      return
    }

    setError(null)
    onSavingChange(true)
    try {
      const wod = await resolveWod(
        {
          name: chosen.name,
          scoring: chosen.scoring,
          time_cap_min: chosen.timeCapMin,
          reps_per_round: chosen.repsPerRound,
          movements: chosen.movements,
          description: chosen.description,
          is_benchmark: chosen.isBenchmark,
        },
        savedWods,
      )

      await save.mutateAsync({
        id: workoutId,
        editing: Boolean(editing),
        workout_date: date,
        wod_id: wod.id,
        wod_name: wod.name,
        // AMRAP/EMOM duram o time cap; for time dura o que o cronometro marcou.
        duration_min: byRounds
          ? (chosen.timeCapMin ?? null)
          : durationSec
            ? Math.max(1, Math.round(durationSec / 60))
            : null,
        rpe: rpe ? Number(rpe) : null,
        rounds: byRounds ? Number(rounds) || 0 : null,
        extra_reps: byRounds ? Number(extraReps) || 0 : null,
        duration_sec: byRounds ? null : durationSec,
        // Copia do WOD: se a definicao mudar depois, o placar historico nao anda.
        reps_per_round: byRounds ? repsPerRound : null,
        scaled,
        note: note.trim() || null,
      })

      onDone()
    } catch {
      onSavingChange(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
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

      <div>
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[10px] uppercase tracking-[0.18em] text-text-secondary">WOD</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              markDirty()
              setCustom((c) => !c)
            }}
          >
            {custom ? 'Usar da lista' : 'Novo WOD'}
          </Button>
        </div>

        {custom ? (
          <div className="flex flex-col gap-3 border border-border-default bg-bg-base/60 p-3">
            <Input
              label="Nome do WOD"
              floating
              placeholder="Ex.: Terça pesada"
              value={customName}
              onChange={(e) => {
                markDirty()
                setCustomName(e.target.value)
              }}
            />
            <div className="grid grid-cols-2 gap-3">
              <Select
                label="Pontuação"
                options={SCORING_OPTIONS}
                value={customScoring}
                onChange={(e) => {
                  markDirty()
                  setCustomScoring(e.target.value as WodScoring)
                }}
              />
              <Input
                label="Tempo"
                floating
                type="number"
                inputMode="numeric"
                min={1}
                suffix="min"
                placeholder="20"
                value={customCap}
                onChange={(e) => {
                  markDirty()
                  setCustomCap(e.target.value)
                }}
              />
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-[10px] uppercase tracking-[0.18em] text-text-secondary">
                Movimentos
              </span>
              {movements.map((m, i) => (
                <div key={m.uid} className="flex items-center gap-2">
                  <Input
                    wrapperClassName="w-20 shrink-0"
                    label="Reps"
                    floating
                    type="number"
                    inputMode="numeric"
                    min={1}
                    placeholder="10"
                    value={m.reps}
                    onChange={(e) => {
                      markDirty()
                      setMovements((p) =>
                        p.map((x) => (x.uid === m.uid ? { ...x, reps: e.target.value } : x)),
                      )
                    }}
                    className="text-sm"
                  />
                  <Input
                    wrapperClassName="min-w-0 flex-1"
                    label="Movimento"
                    floating
                    placeholder="Flexão de braço"
                    value={m.name}
                    onChange={(e) => {
                      markDirty()
                      setMovements((p) =>
                        p.map((x) => (x.uid === m.uid ? { ...x, name: e.target.value } : x)),
                      )
                    }}
                    className="text-sm"
                  />
                  {movements.length > 1 && (
                    <button
                      onClick={() => {
                        markDirty()
                        setMovements((p) => p.filter((x) => x.uid !== m.uid))
                      }}
                      aria-label={`Remover movimento ${i + 1}`}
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
                  setMovements((p) => [...p, { uid: newId(), name: '', reps: '' }])
                }}
              >
                <Plus />
                Movimento
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              {catalog.map((w) => (
                <button
                  key={w.name}
                  onClick={() => {
                    markDirty()
                    setPickedName(w.name)
                  }}
                  aria-pressed={w.name === pickedName}
                  className={cn('tab-btn', w.name === pickedName && 'active')}
                >
                  {w.name}
                </button>
              ))}
            </div>

            {chosen && (
              <div className="mt-3 border border-border-default bg-bg-base/60 p-3">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <span className="font-display text-sm text-white">{chosen.name}</span>
                  <Badge>{SCORING_SHORT[chosen.scoring]}</Badge>
                  {chosen.timeCapMin && <Badge>{chosen.timeCapMin} min</Badge>}
                </div>
                <ul className="flex flex-col gap-1">
                  {chosen.movements.map((m, i) => (
                    <li key={`${m.name}-${i}`} className="flex items-baseline gap-3 text-[12px]">
                      <span className="w-8 shrink-0 text-right font-display text-white">
                        {m.reps}
                      </span>
                      <span className="min-w-0 text-text-secondary">{m.name}</span>
                    </li>
                  ))}
                </ul>
                {chosen.description && (
                  <p className="mt-2 text-[10px] text-text-muted">{chosen.description}</p>
                )}
              </div>
            )}
          </>
        )}
      </div>

      <div>
        <span className="mb-2 block text-[10px] uppercase tracking-[0.18em] text-text-secondary">
          Resultado
        </span>

        {byRounds ? (
          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Rounds completos"
              floating
              type="number"
              inputMode="numeric"
              min={0}
              placeholder="12"
              value={rounds}
              onChange={(e) => {
                markDirty()
                setRounds(e.target.value)
              }}
            />
            <Input
              label="Reps extras"
              floating
              type="number"
              inputMode="numeric"
              min={0}
              placeholder="7"
              value={extraReps}
              onChange={(e) => {
                markDirty()
                setExtraReps(e.target.value)
              }}
              hint="Do round incompleto"
            />
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Minutos"
              floating
              type="number"
              inputMode="numeric"
              min={0}
              suffix="min"
              placeholder="13"
              value={timeMin}
              onChange={(e) => {
                markDirty()
                setTimeMin(e.target.value)
              }}
            />
            <Input
              label="Segundos"
              floating
              type="number"
              inputMode="numeric"
              min={0}
              max={59}
              suffix="s"
              placeholder="42"
              value={timeSec}
              onChange={(e) => {
                markDirty()
                setTimeSec(e.target.value)
              }}
            />
          </div>
        )}

        {totalReps !== null && totalReps > 0 && (
          <p className="mt-2 text-[10px] text-text-muted">
            Placar: <span className="text-text-primary">{fmtInt(totalReps)}</span> repetições no
            total.
          </p>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Input
          label="RPE geral"
          floating
          type="number"
          inputMode="numeric"
          min={1}
          max={10}
          placeholder="9"
          value={rpe}
          onChange={(e) => {
            markDirty()
            setRpe(e.target.value)
          }}
          hint="1 a 10"
        />
        <label className="flex cursor-pointer items-center gap-2 self-end pb-3 text-[11px] text-text-muted">
          <input
            type="checkbox"
            checked={scaled}
            onChange={(e) => {
              markDirty()
              setScaled(e.target.checked)
            }}
            className="size-3.5 accent-white"
          />
          Adaptado (scaled)
        </label>
      </div>

      <Textarea
        label="Nota"
        placeholder="Como foi o WOD."
        value={note}
        onChange={(e) => {
          markDirty()
          setNote(e.target.value)
        }}
      />

      {error && (
        <p role="alert" className="text-[10px] text-fail">
          {error}
        </p>
      )}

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
          {saving ? 'Salvando' : 'Salvar WOD'}
        </Button>
      </div>
    </div>
  )
}
