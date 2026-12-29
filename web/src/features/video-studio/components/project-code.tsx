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
import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  CodeBlock,
  CodeBlockCopyButton,
} from '@/components/ai-elements/code-block'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

import { animationProject } from '../lib/animation-project'
import type { AnimationProgram, SharedProject } from '../types'

export function ProjectCode(props: {
  program: AnimationProgram
  initialPath?: string
}) {
  const { sources } = useMemo(
    () => animationProject(props.program),
    [props.program]
  )
  return <SourceFiles sources={sources} initialPath={props.initialPath} />
}

export function SourceFiles({
  sources,
  initialPath,
}: {
  sources: SharedProject['files']
  initialPath?: string
}) {
  const { t } = useTranslation()
  const view = useRef<HTMLDivElement>(null)
  const [path, setPath] = useState(initialPath ?? sources[0].path)
  const current = sources.find((file) => file.path === path) ?? sources[0]
  const items = sources.map((file) => ({
    value: file.path,
    label: file.title ? `${file.path} · ${file.title}` : file.path,
  }))
  return (
    <div
      ref={view}
      className='bg-background absolute inset-0 overflow-auto rounded-lg border'
    >
      <CodeBlock
        code={current.code}
        filename={current.path.split('/').pop()}
        title={
          items.length === 1 ? (
            t('Generated animation code')
          ) : (
            <Select
              items={items}
              value={current.path}
              onValueChange={(value) => {
                if (!value) return
                if (view.current) view.current.scrollTop = 0
                setPath(value)
              }}
            >
              <SelectTrigger
                size='sm'
                aria-label={t('Source file')}
                className='w-full max-w-xs text-xs normal-case'
              >
                <SelectValue className='min-w-0 truncate' />
              </SelectTrigger>
              <SelectContent align='start' alignItemWithTrigger={false}>
                {items.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    <span className='truncate'>{item.label}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )
        }
        language={current.path.endsWith('.json') ? 'json' : 'javascript'}
        showLineNumbers
        showToolbar
        enableCollapse={false}
        className='[&>div:first-child]:bg-muted my-0 overflow-clip border-0 shadow-none [&>div:first-child]:sticky [&>div:first-child]:top-0 [&>div:first-child]:z-10'
      >
        <CodeBlockCopyButton />
      </CodeBlock>
    </div>
  )
}
