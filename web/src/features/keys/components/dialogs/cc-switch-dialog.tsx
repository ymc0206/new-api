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
import { useQuery } from '@tanstack/react-query'
import {
  Bot,
  Braces,
  Check,
  Code2,
  Monitor,
  Hammer,
  Send,
  Sparkles,
  SquareTerminal,
} from 'lucide-react'
import { useState, useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { CopyButton } from '@/components/copy-button'
import { Dialog } from '@/components/dialog'
import { MultiSelect } from '@/components/multi-select'
import { Button } from '@/components/ui/button'
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from '@/components/ui/combobox'
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { useMediaQuery } from '@/hooks/use-media-query'
import { useStatus } from '@/hooks/use-status'
import { useSystemConfig } from '@/hooks/use-system-config'
import { getBgColorClass } from '@/lib/colors'
import { DEFAULT_SYSTEM_NAME } from '@/lib/constants'
import { requireServerSuccess } from '@/lib/server-error-message'
import { normalizeSystemLogo } from '@/lib/system-branding'
import { cn } from '@/lib/utils'
import { useAuthStore } from '@/stores/auth-store'

import { getApiKeyModels } from '../../api'
import { parseApiKeyGroupRouteConfig } from '../../lib/api-key-form'
import {
  buildCCSwitchURL,
  CC_SWITCH_APP_CONFIGS,
  CODEX_MODEL_DISCOVERY_SETTING,
  getCCSwitchUsageBaseUrl,
  getDefaultCCSwitchEndpoint,
  isValidCCSwitchEndpoint,
  resolveCCSwitchEndpointInfo,
  resolveCCSwitchServerAddress,
  validAgyLimits,
  type AgyModelOptions,
  type CodexModelOptions,
  type CCSwitchAppType,
  type CCSwitchApiFormat,
} from '../../lib/cc-switch'
import { IMPORT_TOOLS } from '../../lib/import-tools'
import {
  buildMagpieURL,
  getMagpieBalance,
  getMagpieEndpoint,
  isMagpieImageModel,
  MAGPIE_API_FORMATS,
  MAGPIE_MODEL_LIMIT,
} from '../../lib/magpie'
import type { ApiKey } from '../../types'
import { CCSwitchModelOptions } from './cc-switch-model-options'
import { MagpieModels } from './magpie-models'

const APP_ICONS = {
  claude: SquareTerminal,
  'claude-desktop': Monitor,
  codex: Code2,
  copilot: Code2,
  gemini: Sparkles,
  agy: Sparkles,
  grokbuild: Hammer,
  opencode: Braces,
  openclaw: Bot,
  hermes: Send,
  pi: SquareTerminal,
  mcode: Code2,
  kimi: SquareTerminal,
  dsh: Code2,
  omp: SquareTerminal,
  workbuddy: Monitor,
  zcode: Code2,
} satisfies Record<CCSwitchAppType, typeof SquareTerminal>

const API_FORMAT_LABELS = {
  anthropic: 'Anthropic Messages',
  openai_chat: 'OpenAI Chat Completions',
  openai_responses: 'OpenAI Responses',
  gemini_native: 'Gemini Native',
} satisfies Record<CCSwitchApiFormat, string>

const CLAUDE_MODEL_FIELDS = [
  { key: 'model', labelKey: 'Primary Model' },
  { key: 'haikuModel', labelKey: 'Haiku Model' },
  { key: 'sonnetModel', labelKey: 'Sonnet Model' },
  { key: 'opusModel', labelKey: 'Opus Model' },
  { key: 'fableModel', labelKey: 'Fable Model' },
]

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  token: Pick<
    ApiKey,
    | 'id'
    | 'unlimited_quota'
    | 'allow_user_quota_query'
    | 'group'
    | 'group_route_config'
  > | null
  tokenKey: string
}

const appOptions = (
  Object.keys(CC_SWITCH_APP_CONFIGS) as CCSwitchAppType[]
).map((value) => {
  const Icon = APP_ICONS[value]
  return {
    value,
    label: CC_SWITCH_APP_CONFIGS[value].label,
    icon: <Icon className='size-4 shrink-0' strokeWidth={1.8} aria-hidden />,
  }
})

function groupProviderName(siteTitle: string, group: string): string {
  const site = [...siteTitle]
  const label = [...group]
  // Leave room for the group suffix, which often distinguishes similar routes.
  const nameBudget = 24 - ' · '.length
  const siteLimit = Math.max(9, nameBudget - label.length)
  const prefix =
    site.length > siteLimit
      ? `${site.slice(0, siteLimit - 1).join('')}…`
      : siteTitle
  const groupLimit = nameBudget - Math.min(siteLimit, site.length)
  const suffix =
    label.length > groupLimit
      ? `${label.slice(0, groupLimit - 4).join('')}…${label.slice(-3).join('')}`
      : group
  return `${prefix} · ${suffix}`
}

export function CCSwitchDialog(props: Props) {
  const { t, i18n } = useTranslation()
  const compact = useMediaQuery('(max-width: 767px)')
  const { status } = useStatus()
  const { logo: configuredLogo } = useSystemConfig()
  const serverAddress = resolveCCSwitchServerAddress(
    status,
    window.location.origin
  )
  const endpointInfo = useMemo(
    () => resolveCCSwitchEndpointInfo(status, window.location.origin),
    [status]
  )
  const [app, setApp] = useState<CCSwitchAppType>('claude')
  const [tool, setTool] = useState<(typeof IMPORT_TOOLS)[number]>(
    IMPORT_TOOLS[0]
  )
  const isMagpie = tool.id === 'magpie'
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set())
  const [selectedApiFormat, setSelectedApiFormat] =
    useState<CCSwitchApiFormat | null>(null)
  const apiFormat =
    selectedApiFormat ??
    (isMagpie
      ? 'openai_responses'
      : CC_SWITCH_APP_CONFIGS[app].defaultApiFormat)
  const [additionalModels, setAdditionalModels] = useState<string[]>([])
  const [backupAddresses, setBackupAddresses] = useState<string[]>([])
  const [agyOptions, setAgyOptions] = useState<Map<string, AgyModelOptions>>(
    new Map()
  )
  const [codexOptions, setCodexOptions] = useState<
    Map<string, CodexModelOptions>
  >(new Map())
  const [useCatalog, setUseCatalog] = useState(false)
  const [customName, setCustomName] = useState<string | null>(null)
  const siteTitle = status?.system_name?.trim() || DEFAULT_SYSTEM_NAME
  const userGroup = useAuthStore((state) => state.auth.user?.group)
  const routeConfig = props.token?.group_route_config
  const primaryGroup = useMemo(
    () =>
      parseApiKeyGroupRouteConfig(routeConfig).find(
        (route) => route.enabled !== false
      )?.group,
    [routeConfig]
  )
  const group =
    primaryGroup?.trim() || props.token?.group?.trim() || userGroup?.trim()
  const appLabel = isMagpie ? 'Magpie' : CC_SWITCH_APP_CONFIGS[app].label
  const defaultName = group
    ? groupProviderName(siteTitle, group)
    : `${siteTitle} ${appLabel}`
  const name = customName ?? defaultName
  const [models, setModels] = useState<Record<string, string>>({})
  const [selectedEndpoint, setSelectedEndpoint] = useState<string | null>(null)
  const consoleBase = getCCSwitchUsageBaseUrl(serverAddress)
  const offerConsole =
    isMagpie &&
    consoleBase.startsWith('https://') &&
    isValidCCSwitchEndpoint(consoleBase) &&
    !endpointInfo.some(
      ({ url }) => getCCSwitchUsageBaseUrl(url) === consoleBase
    )
  const defaultToConsole =
    offerConsole && new URL(consoleBase).origin === window.location.origin
  const endpointAddress =
    selectedEndpoint ?? (defaultToConsole ? consoleBase : endpointInfo[0].url)
  const [usageAddress, setUsageAddress] = useState<string | null>(null)

  const tokenId = props.token?.id ?? 0
  const {
    data: modelsData,
    isLoading: modelsLoading,
    isError: modelsFailed,
  } = useQuery({
    queryKey: ['api-key-models-ccswitch', tokenId],
    queryFn: async () => requireServerSuccess(await getApiKeyModels(tokenId)),
    enabled: props.open && tokenId > 0,
  })

  const modelKinds = useMemo(() => {
    const kinds = new Map<string, 'chat' | 'image' | 'other'>()
    for (const item of modelsData?.data ?? []) {
      if (typeof item === 'string') {
        const id = item.trim()
        if (id) kinds.set(id, isMagpieImageModel(id) ? 'image' : 'chat')
      } else if (item.id.trim()) {
        kinds.set(item.id.trim(), item.kind)
      }
    }
    return kinds
  }, [modelsData?.data])
  const availableModels = [...modelKinds.keys()]
  const modelOptions = useMemo(
    () =>
      [...modelKinds]
        .filter(([, kind]) => kind === 'chat' || app === 'workbuddy')
        .map(([id]) => ({ value: id, label: id })),
    [modelKinds, app]
  )
  const modelIds = useMemo(
    () => modelOptions.map(({ value }) => value),
    [modelOptions]
  )
  const primaryModel = models.model?.trim() ?? ''
  const agyModels = [
    ...new Set([primaryModel, ...additionalModels].filter(Boolean)),
  ]
  const invalidAgyModel =
    !isMagpie &&
    app === 'agy' &&
    agyModels.find((id) => !validAgyLimits(id, agyOptions.get(id)))
  const catalogModels = [
    ...new Set([primaryModel, ...modelIds].filter(Boolean)),
  ]
  const magpieModels = isMagpie
    ? [...new Set([...availableModels, ...additionalModels])]
    : []
  const selectedModels = magpieModels.filter((id) => !excluded.has(id))
  const tooMany = selectedModels.length > MAGPIE_MODEL_LIMIT
  const discover =
    !magpieModels.length ||
    (tooMany &&
      selectedModels.length === availableModels.length &&
      availableModels.every((id) => !excluded.has(id)))
  const invalidSelection = !discover && (tooMany || !selectedModels.length)

  useEffect(() => {
    if (props.open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setModels({})

      setBackupAddresses([])
      setAgyOptions(new Map())
      setCodexOptions(new Map())
      setUseCatalog(false)
      setApp('claude')
      setTool(IMPORT_TOOLS[0])
      setExcluded(new Set())
      setSelectedApiFormat(null)
      setAdditionalModels([])

      setCustomName(null)

      setSelectedEndpoint(null)
      setUsageAddress(null)
    }
  }, [endpointInfo, props.open, tokenId])

  const currentConfig = CC_SWITCH_APP_CONFIGS[app]
  const isClaude = !isMagpie && (app === 'claude' || app === 'claude-desktop')
  const modelRequired = !isMagpie && (!isClaude || apiFormat !== 'anthropic')
  const modelFields = isClaude
    ? CLAUDE_MODEL_FIELDS
    : [{ key: 'model', labelKey: 'Primary Model' }]
  const requiresRouting =
    !isMagpie &&
    ((isClaude && apiFormat !== 'anthropic') ||
      ((app === 'codex' || app === 'grokbuild') &&
        apiFormat !== 'openai_responses'))
  const apiFormats: readonly CCSwitchApiFormat[] = isMagpie
    ? (Object.keys(MAGPIE_API_FORMATS) as CCSwitchApiFormat[])
    : currentConfig.apiFormats
  const endpoint = isMagpie
    ? getMagpieEndpoint(endpointAddress, apiFormat)
    : getDefaultCCSwitchEndpoint(app, endpointAddress, apiFormat)
  const backups = endpointInfo.filter(
    (item) =>
      item.url.startsWith('https://') &&
      getDefaultCCSwitchEndpoint(app, item.url, apiFormat) !== endpoint
  )
  const selectedBackups = backupAddresses.filter((url) =>
    backups.some((item) => item.url === url)
  )
  const usageBaseUrl = usageAddress ?? getCCSwitchUsageBaseUrl(endpointAddress)
  const magpieBalance = isMagpie
    ? getMagpieBalance(
        endpoint,
        usageBaseUrl,
        {
          account: props.token?.allow_user_quota_query
            ? t('Account balance')
            : undefined,
          key: t('API Key Quota'),
          used: t('Used'),
          total: t('Total'),
          unlimited: props.token?.unlimited_quota ? t('Unlimited') : undefined,
        },
        status?.quota_per_unit
      )
    : null
  const endpointOptions = endpointInfo.map((item) => ({
    value: item.url,
    label: item.route || item.url,
    description: [item.route && item.url, item.description]
      .filter(Boolean)
      .join(' · '),
    icon: item.color ? (
      <span
        className={cn('block size-2 rounded-full', getBgColorClass(item.color))}
      />
    ) : undefined,
  }))
  if (offerConsole) {
    endpointOptions.unshift({
      value: consoleBase,
      label: consoleBase,
      description: '',
      icon: undefined,
    })
  }
  const usageOptions = [
    ...new Set(
      [...endpointInfo.map((item) => item.url), serverAddress].map(
        getCCSwitchUsageBaseUrl
      )
    ),
  ].map((url) => ({ value: url, label: url }))

  const handleAppChange = (val: string) => {
    const appVal = val as CCSwitchAppType
    setAgyOptions(new Map())
    setCodexOptions(new Map())
    setUseCatalog(false)
    setApp(appVal)
    setSelectedApiFormat(null)
    setAdditionalModels([])
    setCustomName(null)
    setModels({})
  }

  const handleSubmit = () => {
    if (invalidAgyModel) return
    if (modelRequired && !models.model?.trim()) {
      toast.warning(t('Please select a primary model'))
      return
    }
    const key = props.tokenKey.startsWith('sk-')
      ? props.tokenKey
      : `sk-${props.tokenKey}`
    const iconUrl = normalizeSystemLogo(status?.logo || configuredLogo)
    const url = isMagpie
      ? buildMagpieURL({
          name,
          apiKey: key,
          apiFormat,
          endpoint: endpointAddress,
          serverAddress,
          models: discover ? [] : selectedModels,
          balance: magpieBalance,
          iconUrl,
        })
      : buildCCSwitchURL({
          app,
          apiFormat,
          name,
          models,
          additionalModels,
          backupAddresses: selectedBackups,
          agyOptions,
          codexOptions,
          useCodexCatalog: useCatalog,
          apiKey: key,
          serverAddress,
          iconUrl,
          endpoint,
          usageBaseUrl,
          language: i18n.resolvedLanguage || i18n.language,
        })
    window.open(url, '_blank')
    if (!magpieBalance?.manual) props.onOpenChange(false)
  }

  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={isMagpie ? t('Import to Magpie') : t('Import to CC Switch')}
      description={
        !isMagpie && t('Use CC Switch v4.0.52 or later for all import options.')
      }
      headerActions={
        <RadioGroup
          aria-label={t('Import tool')}
          value={tool.id}
          onValueChange={(value) => {
            const nextTool = IMPORT_TOOLS.find((option) => option.id === value)
            if (!nextTool) return
            if (offerConsole && selectedEndpoint === consoleBase) {
              setSelectedEndpoint(null)
            }
            setTool(nextTool)
            setAgyOptions(new Map())
            setCodexOptions(new Map())
            setUseCatalog(false)
            setSelectedApiFormat(null)
            setAdditionalModels([])
            setExcluded(new Set())
            setCustomName(null)
            setModels({})
          }}
          className='bg-muted grid grid-cols-2 gap-1 rounded-lg p-1 sm:col-start-2 sm:row-span-2 sm:row-start-1 sm:w-64 sm:self-center'
        >
          {IMPORT_TOOLS.map((option) => (
            <Label
              key={option.id}
              htmlFor={`import-tool-${option.id}`}
              className={cn(
                'text-muted-foreground hover:text-foreground has-focus-visible:ring-ring relative flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md text-sm has-focus-visible:ring-2',
                tool.id === option.id &&
                  'bg-background text-foreground shadow-sm'
              )}
            >
              <RadioGroupItem
                id={`import-tool-${option.id}`}
                value={option.id}
                className='sr-only absolute!'
              />
              <img src={option.icon} alt='' className='size-4' />
              {option.name}
            </Label>
          ))}
        </RadioGroup>
      }
      headerClassName='gap-2 border-b pb-3 sm:grid sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-x-4 sm:gap-y-1 sm:pr-7'
      titleClassName='pr-6 leading-6 font-semibold sm:pr-0'
      descriptionClassName='text-xs sm:col-start-1'
      contentClassName='gap-3 sm:max-w-[min(54rem,calc(100%-2rem))] sm:pt-5'
      footerClassName='flex-row flex-wrap items-center justify-end gap-2 py-3 sm:py-3'
      footer={
        <>
          <Button
            variant='ghost'
            className='mr-auto px-1.5 max-[365px]:size-7'
            role='link'
            aria-label={`${t('Download')} ${tool.name}`}
            render={
              <a
                href={tool.download}
                target='_blank'
                rel='noopener noreferrer'
              />
            }
          >
            <img src={tool.icon} alt='' className='size-4' />
            <span className='hidden sm:inline'>
              {t('Download')} {tool.name}
            </span>
            <span className='hidden min-[365px]:inline sm:hidden'>
              {t('Download')}
            </span>
          </Button>
          <Button variant='outline' onClick={() => props.onOpenChange(false)}>
            {t('Cancel')}
          </Button>
          <Button
            disabled={
              Boolean(invalidAgyModel) ||
              (isMagpie && (modelsLoading || invalidSelection))
            }
            onClick={handleSubmit}
          >
            {isMagpie ? t('Open Magpie') : t('Open CC Switch')}
          </Button>
        </>
      }
    >
      <div
        className={cn(
          'grid min-w-0 gap-3 md:gap-5',
          !isMagpie && 'md:grid-cols-[13rem_minmax(0,1fr)]'
        )}
      >
        {!isMagpie && compact && (
          <Field className='min-w-0 gap-1.5'>
            <FieldLabel htmlFor='cc-switch-app'>{t('Application')}</FieldLabel>
            <Combobox
              id='cc-switch-app'
              aria-label={t('Application')}
              className='h-8'
              options={appOptions}
              value={app}
              showSelectedIcon
              onValueChange={(value: string | null) => {
                if (value && value !== app) handleAppChange(value)
              }}
            />
          </Field>
        )}
        {!isMagpie && !compact && (
          <div className='flex min-h-80 min-w-0 flex-col gap-1.5 border-r pr-3'>
            <span id='cc-switch-app-label' className='px-2 text-sm font-medium'>
              {t('Application')}
            </span>
            <div className='relative flex-1'>
              <ScrollArea className='absolute! inset-0 overflow-clip'>
                <RadioGroup
                  aria-labelledby='cc-switch-app-label'
                  value={app}
                  onValueChange={handleAppChange}
                  className='relative gap-0.5 pr-1'
                >
                  {appOptions.map(({ value, icon, label }) => (
                    <Label
                      key={value}
                      htmlFor={`app-${value}`}
                      className={cn(
                        'has-focus-visible:ring-ring relative min-h-9 min-w-0 cursor-pointer rounded-lg px-2 py-1.5 text-[13px] transition-colors has-focus-visible:ring-2 has-focus-visible:ring-inset',
                        app === value
                          ? 'bg-primary/10 text-primary font-semibold'
                          : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                      )}
                    >
                      <RadioGroupItem
                        value={value}
                        id={`app-${value}`}
                        className='sr-only absolute!'
                      />
                      {icon}
                      <span className='min-w-0 leading-4 break-words'>
                        {label}
                      </span>
                      {app === value && (
                        <Check
                          className='ml-auto size-3.5 shrink-0'
                          aria-hidden
                        />
                      )}
                    </Label>
                  ))}
                </RadioGroup>
              </ScrollArea>
            </div>
          </div>
        )}

        <FieldGroup className='min-w-0 gap-3 [&_[data-slot=combobox-chip]]:max-w-full [&_[data-slot=field]]:min-w-0 [&_[data-slot=field]]:gap-1.5'>
          <div className='grid gap-3 sm:grid-cols-2'>
            <Field>
              <FieldLabel htmlFor='cc-switch-name'>{t('Name')}</FieldLabel>
              <Input
                id='cc-switch-name'
                value={name}
                onChange={(event) => setCustomName(event.target.value)}
                placeholder={defaultName}
              />
            </Field>

            <Field className='min-w-0'>
              <FieldLabel htmlFor='cc-switch-api-format'>
                {t('API Format')}
              </FieldLabel>
              <Select
                value={apiFormat}
                onValueChange={(value) => {
                  if (value) setSelectedApiFormat(value)
                }}
              >
                <SelectTrigger
                  id='cc-switch-api-format'
                  aria-label={t('API Format')}
                >
                  <SelectValue>
                    <span className='truncate'>
                      {t(API_FORMAT_LABELS[apiFormat])}
                    </span>
                  </SelectValue>
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false}>
                  <SelectGroup>
                    {apiFormats.map((format) => (
                      <SelectItem key={format} value={format}>
                        {t(API_FORMAT_LABELS[format])}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              {requiresRouting && (
                <FieldDescription className='text-xs'>
                  {t('This format requires CC Switch routing.')}
                </FieldDescription>
              )}
            </Field>
            <Field className='min-w-0'>
              <FieldLabel htmlFor='cc-switch-endpoint'>
                {t('API Endpoint')}
              </FieldLabel>
              <Combobox
                id='cc-switch-endpoint'
                aria-label={t('API Endpoint')}
                showSelectedIcon
                className='h-8'
                options={endpointOptions}
                value={endpointAddress}
                onValueChange={(value) => {
                  if (!value) return
                  setSelectedEndpoint(value)
                  setBackupAddresses((prev) =>
                    prev.filter(
                      (url) =>
                        getCCSwitchUsageBaseUrl(url) !==
                        getCCSwitchUsageBaseUrl(value)
                    )
                  )
                }}
                placeholder={t('API Endpoint')}
                emptyText={t('No matching items')}
              />
              <FieldDescription className='text-xs break-all'>
                {endpoint}
              </FieldDescription>
            </Field>

            <Field className='min-w-0'>
              <FieldLabel htmlFor='cc-switch-usage-address'>
                {t('Balance Query Address')}
              </FieldLabel>
              <Combobox
                id='cc-switch-usage-address'
                aria-label={t('Balance Query Address')}
                className='h-8'
                options={usageOptions}
                value={usageBaseUrl}
                onValueChange={setUsageAddress}
                emptyText={t('No matching items')}
              />
              {!isMagpie && (
                <FieldDescription className='text-xs'>
                  {t('This address must serve /api/usage/token/.')}
                </FieldDescription>
              )}
              {isMagpie && !magpieBalance && (
                <FieldDescription className='text-xs'>
                  {t(
                    'Magpie requires an HTTPS API endpoint for balance queries.'
                  )}
                </FieldDescription>
              )}
              {magpieBalance && (
                <FieldDescription className='text-xs'>
                  {props.token?.allow_user_quota_query && (
                    <>{t('Account balance')} · </>
                  )}
                  {t('API Key Quota')} · {t('Used')}
                  {props.token?.unlimited_quota && <> · {t('Unlimited')}</>}
                </FieldDescription>
              )}
            </Field>
          </div>
          {magpieBalance &&
            props.token?.unlimited_quota &&
            !props.token.allow_user_quota_query && (
              <p className='text-muted-foreground text-xs'>
                {t(
                  'Enable “Allow querying user quota” for this unlimited API key to display the account balance.'
                )}
              </p>
            )}
          {magpieBalance && (
            <>
              {magpieBalance.manual && (
                <p className='text-muted-foreground text-xs'>
                  {t(
                    'After importing, paste the balance URL and balance field into the advanced settings for this provider in Magpie. Use GET.'
                  )}
                </p>
              )}
              <div className='flex flex-wrap gap-2'>
                <CopyButton
                  size='sm'
                  variant='outline'
                  value={magpieBalance.url}
                  aria-label={t('Copy balance URL')}
                >
                  {t('Copy balance URL')}
                </CopyButton>
                <CopyButton
                  size='sm'
                  variant='outline'
                  value={magpieBalance.fullPath}
                  aria-label={t('Copy balance field')}
                >
                  {t('Copy balance field')}
                </CopyButton>
              </div>
            </>
          )}
          {!isMagpie && backups.length > 0 && (
            <Field>
              <FieldLabel htmlFor='cc-switch-backups'>
                {t('Backup API endpoints')}
              </FieldLabel>
              <MultiSelect
                id='cc-switch-backups'
                options={backups.map(({ url, route }) => ({
                  label: url,
                  value: url,
                  hint: route,
                }))}
                selected={selectedBackups}
                onChange={setBackupAddresses}
                placeholder={t('Select backup endpoints (optional)')}
                maxVisibleChips={2}
              />
            </Field>
          )}
          {isMagpie ? (
            <MagpieModels
              modelKinds={modelKinds}
              models={magpieModels}
              excluded={excluded}
              onExcludedChange={setExcluded}
              onAdd={(id) => setAdditionalModels((current) => [...current, id])}
              loading={modelsLoading}
              failed={modelsFailed}
              discover={discover}
              overLimit={tooMany && !discover}
            />
          ) : (
            <FieldSet className='min-w-0 gap-3 border-t pt-3'>
              <FieldLegend variant='label' className='sr-only'>
                {t('Models')}
              </FieldLegend>
              <div className='grid gap-3 sm:grid-cols-2'>
                {modelFields.map((field) => (
                  <Field
                    key={field.key}
                    className={cn(
                      'min-w-0',
                      field.key === 'model' && 'sm:col-span-2'
                    )}
                  >
                    <FieldLabel htmlFor={`cc-switch-${field.key}`}>
                      {t(field.labelKey)}
                      {field.key === 'model' && modelRequired && (
                        <span className='text-destructive ml-0.5'>*</span>
                      )}
                    </FieldLabel>
                    <Combobox
                      items={modelIds}
                      value={models[field.key] || null}
                      inputValue={models[field.key] ?? ''}
                      onValueChange={(value) => {
                        if (value) {
                          setModels((prev) => ({ ...prev, [field.key]: value }))
                        }
                      }}
                      onInputValueChange={(value, details) => {
                        if (details.reason === 'input-change') {
                          setModels((prev) => ({ ...prev, [field.key]: value }))
                        }
                      }}
                    >
                      <ComboboxInput
                        id={`cc-switch-${field.key}`}
                        aria-label={t(field.labelKey)}
                        triggerAriaLabel={t(field.labelKey)}
                        placeholder={t('Select or enter model name')}
                      />
                      <ComboboxContent>
                        <ComboboxEmpty>{t('No models found')}</ComboboxEmpty>
                        <ComboboxList>
                          {(id: string) => (
                            <ComboboxItem key={id} value={id}>
                              <span className='min-w-0 break-all'>{id}</span>
                            </ComboboxItem>
                          )}
                        </ComboboxList>
                      </ComboboxContent>
                    </Combobox>
                  </Field>
                ))}
                {(app === 'copilot' || app === 'agy') && (
                  <Field className='min-w-0 sm:col-span-2'>
                    <FieldLabel htmlFor='cc-switch-additional-models'>
                      {t('Additional Models')}
                    </FieldLabel>
                    <MultiSelect
                      id='cc-switch-additional-models'
                      options={modelOptions.filter(
                        (option) => option.value !== models.model?.trim()
                      )}
                      selected={additionalModels}
                      onChange={setAdditionalModels}
                      placeholder={t('Select or enter additional models')}
                      emptyText={t('No models found')}
                      maxVisibleChips={3}
                      allowCreate
                    />
                  </Field>
                )}
              </div>
              {app === 'agy' && (
                <>
                  <CCSwitchModelOptions
                    key='agy'
                    app='agy'
                    models={agyModels}
                    options={agyOptions}
                    onChange={setAgyOptions}
                  />
                  {invalidAgyModel && (
                    <p
                      role='alert'
                      className='text-destructive text-xs break-words'
                    >
                      {t(
                        'Set a positive context window for {{model}} in Model options. It must be at least twice the output limit.',
                        { model: invalidAgyModel }
                      )}
                    </p>
                  )}
                </>
              )}
              {app === 'codex' && apiFormat === 'openai_responses' && (
                <div className='flex min-w-0 flex-wrap items-center justify-between gap-2'>
                  <Label className='min-h-8 cursor-pointer leading-snug'>
                    <Switch
                      checked={useCatalog}
                      onCheckedChange={setUseCatalog}
                    />
                    {t('Sync available models with Codex')}
                  </Label>
                  {useCatalog && (
                    <CCSwitchModelOptions
                      key='codex'
                      app='codex'
                      models={catalogModels}
                      options={codexOptions}
                      onChange={setCodexOptions}
                    />
                  )}
                  {useCatalog && (
                    <div className='flex w-full min-w-0 flex-wrap items-center gap-2'>
                      <FieldDescription className='min-w-0 flex-1 basis-60 text-xs'>
                        {t(
                          'If the model list is empty, add this setting under [features] in Codex config.toml and restart Codex.'
                        )}
                      </FieldDescription>
                      <CopyButton
                        size='sm'
                        variant='outline'
                        value={CODEX_MODEL_DISCOVERY_SETTING}
                        aria-label={t('Copy settings')}
                      >
                        {t('Copy settings')}
                      </CopyButton>
                    </div>
                  )}
                </div>
              )}
              {!modelRequired && (
                <FieldDescription className='text-xs'>
                  {t("Leave blank to use the client's default models.")}
                </FieldDescription>
              )}
            </FieldSet>
          )}
        </FieldGroup>
      </div>
    </Dialog>
  )
}
