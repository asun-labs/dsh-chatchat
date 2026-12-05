// Modified by DSH ChatChat contributors. See MODIFICATIONS.md.
// Modifications Copyright (c) 2026 DSH ChatChat contributors.

import { createElement as h, useEffect, useRef, useState } from 'react'
import { BotMark } from './mark.js'
import { AvatarEditor } from './bot-settings.js'
import { randomRobotAvatar } from './robot-avatars.js'
import { DEFAULT_SHAPES, DEFAULT_COLORS } from './characters.js'
import { ChevronLeftIcon, CloseIcon } from './icons.js'
import { useEscape } from './overlay-hooks.js'
import { createPayload, freshBotName, teamModel } from './bot-draft.js'
import { ModelMenu, useAgentModels } from './model-menu.js'
import { CliList, ReadingModels, RunModeSwitch, useLocalAgents } from './agent-cards.js'
import { agentAvatar, routeOf } from './agent-routes.js'
import { hostText, t } from './i18n.js'
import { nameProblem } from '../shared/mentions.js'

const pick = list => list[Math.floor(Math.random() * list.length)]
const randomLook = (avoid = {}) => {
  const shapes = DEFAULT_SHAPES.filter(shape => shape !== avoid.shape)
  const colors = DEFAULT_COLORS.filter(color => color !== avoid.color)
  return { shape: pick(shapes), color: pick(colors) }
}

// The new-Bot form: what it runs on, then look, name and model. Nothing exists until Create.
// `inline` drops the pane's header for a form shown inside Settings.
export function CreateBot({ roster, actions, start, brief = '', onBack, canGoBack, onCreated, inline = false }) {
  const [look, setLook] = useState(() => randomLook())
  const [image, setImage] = useState(() => randomRobotAvatar()?.image ?? null)
  const [name, setName] = useState(start?.name ?? '')
  const [instructions, setInstructions] = useState(start?.instructions ?? '')
  const [mode, setMode] = useState('model')
  const [model, setModel] = useState(() => teamModel(roster))
  const [agentModel, setAgentModel] = useState('')
  const [ownLook, setOwnLook] = useState(false)
  const [effort, setEffort] = useState(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const frame = useRef(null)
  const localAgents = useLocalAgents(mode === 'local')
  const [reading, readModels] = useAgentModels(actions)
  const local = mode === 'local'
  const chosen = local ? agentModel : model
  useEscape(onBack)
  // Inside Settings the form opens below other sections, so it scrolls itself into view.
  useEffect(() => { if (inline) frame.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }) }, [])
  const fallbackName = freshBotName(roster, t('New Bot'))
  const finalName = name.trim() || fallbackName
  const clash = roster.bots.some(bot => bot.name.toLowerCase() === finalName.toLowerCase())
  const problem = nameProblem(finalName)
  const blocked = busy || clash || Boolean(problem) || (local && chosen === '')
  const create = async () => {
    if (blocked) return
    setError('')
    setBusy(true)
    try {
      const bot = await actions.createBot(createPayload({ name: finalName, look, image: local && !ownLook ? null : image, model: chosen || null, effort: local ? undefined : effort, brief, instructions, ownLook, sectionId: start?.sectionId }))
      onCreated(bot)
    } catch (failure) {
      setError(failure?.message ?? String(failure))
      setBusy(false)
    }
  }
  const pickAgent = (agent) => {
    setAgentModel(`${agent.route}/default`)
    readModels(agent.route)
  }
  const worn = local && chosen !== '' && !ownLook ? agentAvatar(routeOf(chosen))?.image : undefined
  const previewLook = worn ? { ...look, image: worn } : image ? { ...look, image } : look
  const card = h('div', { className: 'bt-create-card' },
    h(RunModeSwitch, { mode, setMode }),
    h('div', { className: 'bt-create-preview' },
      // The key remounts the mark, so every new pick plays the pop.
      h('span', { key: `${look.shape}:${look.color}:${previewLook.image ? 'photo' : ''}`, className: 'bt-create-pop' },
        h(BotMark, { look: previewLook, bot: { id: 'new-bot' }, size: 44, live: true, gaze: true, pokeable: true })),
      h('span', { className: 'bt-create-name' }, finalName)),
    h('div', { className: 'bt-create-step' }, t('Look')),
    h(AvatarEditor, {
      inline: true, bot: { id: 'new-bot', color: look.color, avatar: { shape: look.shape, image } }, actions,
      run: promise => Promise.resolve(promise).catch(failure => setError(failure?.message ?? String(failure))),
      onUpdate: patch => {
        setOwnLook(true)
        if (patch.avatar === null) {
          setLook(randomLook())
          setImage(randomRobotAvatar()?.image ?? null)
        } else if (patch.avatar) {
          setLook(current => ({ ...current, shape: patch.avatar.shape ?? current.shape }))
          setImage(patch.avatar.image ?? null)
        }
        return Promise.resolve()
      },
    }),
    h('label', { className: 'bt-field' },
      h('span', { className: 'bt-field-label' }, t('Name')),
      h('input', {
        className: 'bt-input', autoFocus: !inline, value: name, placeholder: fallbackName, maxLength: 40, 'aria-label': t('Name'),
        onChange: event => setName(event.target.value),
        onKeyDown: (event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); void create() } },
      }),
      problem ? h('span', { className: 'bt-note bt-danger' }, hostText(problem))
        : clash ? h('span', { className: 'bt-note bt-danger' }, t('A Bot named {name} already exists', { name: finalName })) : null),
    h('label', { className: 'bt-field' },
      h('span', { className: 'bt-field-label' }, t('Responsibilities')),
      h('textarea', { className: 'bt-input bt-input-area', rows: 5, value: instructions, maxLength: 200000,
        'aria-label': t('Responsibilities'), placeholder: t('For example: write product proposals, clarify requirements, and produce actionable plans.'),
        onChange: event => setInstructions(event.target.value) }),
      h('span', { className: 'bt-note' }, t('Describe what this Bot does and how it should work. You can edit this in Bot settings.'))),
    local ? h('div', { className: 'bt-field' },
      h('span', { className: 'bt-field-label' }, t('Local agent')),
      h(CliList, { ...localAgents, selected: routeOf(chosen), onPick: pickAgent, actions }),
      routeOf(chosen) === 'local-pi-cli' ? h('span', { className: 'bt-note' }, t('Pi requires Full access. Select it explicitly in this Bot’s permissions before chatting.')) : null) : null,
    !local || chosen !== '' ? h('div', { className: 'bt-field' },
      h('span', { className: 'bt-field-label' }, t('Model'), local && reading ? h(ReadingModels) : null),
      h(ModelMenu, { bot: { id: 'new-bot', name: finalName, model: chosen || undefined, effort: local ? undefined : effort }, roster, actions, wide: true,
        ...(local ? {} : { inherited: true }),
        onPick: (ref) => { if (local) { setAgentModel(ref); return } setModel(ref ?? ''); setEffort(undefined) },
        onPickEffort: picked => setEffort(picked ?? null), withEfforts: local || Boolean(chosen) }),
      h('span', { className: 'bt-note' }, chosen
        ? t('The Bot runs on this model. You can change it later in its details.')
        : roster.defaultModel
          ? t('Follows the global default model.')
          : t('Add a provider and a model in Seal Harness first, or pick one in the Bot\'s chat later.'))) : null,
    error ? h('div', { className: 'bt-error', role: 'alert', style: { padding: 0 } }, error) : null,
    h('div', { className: 'bt-create-foot' },
      h('button', { type: 'button', className: 'bt-soft', onClick: onBack }, canGoBack ? t('Back') : t('Cancel')),
      h('button', { type: 'button', className: 'bt-send bt-create-go', disabled: blocked, onClick: () => void create() }, busy ? t('Creating…') : t('Create'))))
  if (inline) return h('div', { ref: frame, className: 'bt-create-inline', role: 'group', 'aria-label': t('Create Bot') }, card)
  return h('div', { className: 'bt-create', role: 'dialog', 'aria-label': t('Create Bot') },
    h('div', { className: 'bt-create-head' },
      canGoBack ? h('button', { type: 'button', className: 'bt-icon-btn', 'aria-label': t('Back to new chat'), onClick: onBack }, h(ChevronLeftIcon)) : h('span', { className: 'bt-create-gap' }),
      h('span', { className: 'bt-create-title' }, t('Create Bot')),
      h('button', { type: 'button', className: 'bt-icon-btn', 'aria-label': t('Close'), onClick: () => actions.closeOverlay() }, h(CloseIcon))),
    h('div', { className: 'bt-create-body' }, card))
}
