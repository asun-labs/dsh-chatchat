import React, { useEffect, useRef } from 'react'
import { runStatsOf } from './text.js'
import { t } from './i18n.js'

export function BotChatView({ renderSlot }) {
  return renderSlot('conversation.session', { view: 'chat' })
}

function SessionPanel({ view, renderSlot, useStore, actions, openView, useProjection }) {
  const stats = useRef(null)
  useEffect(() => {
    // 原生弹层先在 document 关闭；捕获阶段标记，避免冒泡到宿主时再关闭详情。
    const escape = event => {
      if (event.key === 'Escape' && stats.current?.querySelector('[aria-expanded="true"]')) event.preventDefault()
    }
    const scope = stats.current?.ownerDocument.defaultView
    if (!scope) return undefined
    scope.addEventListener('keydown', escape, true)
    return () => scope.removeEventListener('keydown', escape, true)
  }, [view])
  const request = useStore(state => state.viewRequest ?? null)
  const pressure = useProjection('contextPressure')
  if (view === 'trajectory') return <div className="bt-native-trajectory">
    {renderSlot('seal.bot.trajectory', {
      viewRequest: request, completeViewRequest: actions.completeViewRequest, openView,
    })}
  </div>
  const context = runStatsOf({ contextPressure: pressure })[0]
  return <section ref={stats} className="bt-session-stats" aria-label={t('Session statistics')}>
    <h3>{t('Session statistics')}</h3>
    <div className="bt-session-stat-pills">{renderSlot('seal.bot.stats', {})}
      {context && <span title={context.title}>{context.text}</span>}
    </div>
  </section>
}

// 保留原生注入、语言与子槽，面板只改变挂载位置，不复制轨迹或统计逻辑。
export function installSessionPanels(ctx) {
  const slots = ctx.slots
  slots.inject('seal.bot.panel', () => {
    let source, release
    const sync = () => {
      const next = slots.entries('conversation.session').find(entry => entry.store && entry.inject)
      if (source === next) return
      release?.()
      source = next
      release = next ? slots.register({ name: 'seal.bot.panel', store: next.store, inject: next.inject,
        children: {
          'seal.bot.trajectory': { kind: 'single', scope: 'session' },
          'seal.bot.stats': { kind: 'list', scope: 'session' },
        },
      }, SessionPanel) : undefined
    }
    const off = slots.subscribe('conversation.session', sync)
    sync()
    return () => { off(); release?.() }
  })
  slots.inject('seal.bot.trajectory', () => {
    const images = 'conversation.trajectory.images'
    const localImages = 'seal.bot.trajectory.images'
    let source, release, imagesReleases = []
    const syncImages = () => {
      imagesReleases.forEach(off => off())
      imagesReleases = source ? slots.entries(images).map(entry => slots.register({
        name: localImages, ...entry.options, store: entry.store, inject: entry.inject, locale: entry.locale,
      }, entry.component)) : []
    }
    const sync = () => {
      const next = slots.entries('conversation.view').find(entry => entry.options.id === 'trajectory')
      if (source === next) return
      imagesReleases.forEach(off => off()); imagesReleases = []
      release?.()
      source = next
      release = next ? slots.register({ name: 'seal.bot.trajectory', store: next.store,
        inject: next.inject, locale: next.locale,
        children: { [localImages]: { kind: 'single', scope: 'session' } },
      }, props => <next.component {...props} renderSlot={(name, owner, options) =>
        props.renderSlot(name === images ? localImages : name, owner, options)} />) : undefined
      syncImages()
    }
    const off = slots.subscribe('conversation.view', sync)
    const offImages = slots.subscribe(images, syncImages)
    sync()
    return () => { off(); offImages(); imagesReleases.forEach(off => off()); release?.() }
  })
  slots.inject('seal.bot.stats', () => {
    let sources = [], releases = []
    const sync = () => {
      const next = slots.entries('conversation.composer.dock')
        .filter(entry => ['activity', 'usage'].includes(entry.options.id) && entry.locale === 'chat')
      if (next.length === sources.length && next.every((entry, i) => entry === sources[i])) return
      releases.forEach(off => off())
      sources = next
      releases = next.map(entry => slots.register({ name: 'seal.bot.stats', ...entry.options,
        store: entry.store, inject: entry.inject, locale: entry.locale,
      }, entry.component))
    }
    const off = slots.subscribe('conversation.composer.dock', sync)
    sync()
    return () => { off(); releases.forEach(off => off()) }
  })
}
