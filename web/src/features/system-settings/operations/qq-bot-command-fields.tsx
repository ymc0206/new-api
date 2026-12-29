/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import {
  Activity,
  Boxes,
  MessageCircle,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { useController, useFormContext } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

import {
  SettingsControlGroup,
  SettingsSwitchField,
} from '../components/settings-form-layout'
import type { QQBotFormValues } from './lib/qq-bot-settings'

type QQBotSwitch = {
  id: string
  label: string
  example?: string
  description?: string
}

export function QQBotCommandFields() {
  const { t } = useTranslation()
  const common = [
    { id: 'balance', label: t('Account balance'), example: '余额' },
    { id: 'checkin', label: t('Daily Check-in'), example: '签到' },
    { id: 'lottery', label: t('Lottery draw'), example: '抽奖 3' },
    {
      id: 'usage',
      label: t('Usage reminder'),
      example: '今日用量',
      description: t('Directs users to the website to view usage.'),
    },
  ]
  const menu = { id: 'menu', label: t('Help menu'), example: '菜单' }
  const sections = [
    {
      scope: 'group',
      title: t('Group commands'),
      icon: Users,
      items: [
        menu,
        ...common,
        { id: 'status', label: t('Site status'), example: '状态 default' },
        { id: 'models', label: t('Model List'), example: '模型 gpt' },
        { id: 'price', label: t('Model Pricing'), example: '价格 gpt-4o' },
        {
          id: 'route',
          label: t('Public group details'),
          example: '线路 default',
          description: t(
            'Answers questions using public group descriptions, multipliers and model counts.'
          ),
        },
        {
          id: 'diagnose',
          label: t('Request diagnostics'),
          example: '查错 请求ID',
          description: t(
            'Only checks the linked member’s own errors. The group sees a cause and advice, never the log.'
          ),
        },
      ],
    },
    {
      scope: 'private',
      title: t('Private commands'),
      icon: MessageCircle,
      items: [
        menu,
        ...common,
        {
          id: 'bind',
          label: t('Account binding'),
          example: '绑定',
          description: t(
            'Controls both private and group binding. Existing links are kept.'
          ),
        },
        {
          id: 'admission',
          label: t('Group join instructions'),
          example: '入群',
          description: t('Does not change automatic group approval.'),
        },
      ],
    },
  ]

  return (
    <QQBotSwitchGroups
      name='disabled_commands'
      description={t(
        'Disabled commands are hidden from the bot menu and ignored, including aliases and slash commands.'
      )}
      sections={sections}
    />
  )
}

export function QQBotNotificationFields() {
  const { t } = useTranslation()
  return (
    <QQBotSwitchGroups
      name='disabled_notifications'
      description={t(
        'These switches apply to all notification groups selected in General Settings. Channel alerts include internal channel names.'
      )}
      sections={[
        {
          scope: 'pricing',
          title: t('Pricing and channels'),
          icon: Activity,
          items: [
            {
              id: 'group.ratio',
              label: t('Group ratio changes'),
              description: t(
                'Shows the previous and new multipliers for public groups.'
              ),
            },
            { id: 'group.price', label: t('Group request price changes') },
            { id: 'channel.fault', label: t('Channel failures') },
            { id: 'channel.recovery', label: t('Channel recoveries') },
          ],
        },
        {
          scope: 'models',
          title: t('Model availability'),
          icon: Boxes,
          items: [
            { id: 'model.listed', label: t('Models listed') },
            { id: 'model.delisted', label: t('Models delisted') },
            { id: 'group.joined', label: t('Models added to groups') },
            { id: 'group.left', label: t('Models removed from groups') },
          ],
        },
      ]}
    />
  )
}

function QQBotSwitchGroups(props: {
  name: 'disabled_commands' | 'disabled_notifications'
  description: string
  sections: {
    scope: string
    title: string
    icon: LucideIcon
    items: QQBotSwitch[]
  }[]
}) {
  const form = useFormContext<QQBotFormValues>()
  const { field } = useController({ control: form.control, name: props.name })
  return (
    <div className='space-y-4'>
      <p className='text-muted-foreground text-sm leading-relaxed'>
        {props.description}
      </p>
      <div className='grid grid-cols-1 items-start gap-5 @min-[48rem]:grid-cols-2'>
        {props.sections.map((section) => (
          <section
            key={section.scope}
            aria-label={section.title}
            className='min-w-0'
          >
            <h3 className='mb-3 flex items-center gap-2 text-base font-semibold'>
              <section.icon
                className='text-primary size-5'
                aria-hidden='true'
              />
              {section.title}
            </h3>
            <SettingsControlGroup className='bg-card space-y-0 divide-y px-4 py-0'>
              {section.items.map((command: QQBotSwitch) => {
                const key =
                  props.name === 'disabled_commands' && command.id !== 'bind'
                    ? `${section.scope}.${command.id}`
                    : command.id
                return (
                  <SettingsSwitchField
                    key={key}
                    controlId={`qq-${props.name}-${key}`}
                    label={
                      <span className='flex flex-wrap items-center gap-2 leading-5'>
                        {command.label}
                        {command.example && (
                          <code className='bg-muted text-muted-foreground rounded px-1.5 text-xs leading-5 font-normal'>
                            {command.example}
                          </code>
                        )}
                      </span>
                    }
                    description={command.description}
                    className='min-h-14 py-3'
                    checked={!field.value.includes(key)}
                    disabled={form.formState.isSubmitting}
                    onCheckedChange={(enabled) => {
                      const disabled = enabled
                        ? field.value.filter((item) => item !== key)
                        : [...field.value, key]
                      field.onChange(disabled.sort())
                    }}
                  />
                )
              })}
            </SettingsControlGroup>
          </section>
        ))}
      </div>
    </div>
  )
}
