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
import { Link } from '@tanstack/react-router'
import { ArrowRight, BookOpen, Brain, Images, LayoutGrid } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

import { MEDIA_WORKSPACE_URL, type HomeTemplate } from '../../constants'
import { ProtocolPreview } from '../hero-terminal-demo'

interface HeroProps {
  isAuthenticated: boolean
  docsUrl: string
  mediaWorkspaceUrl?: string
  template: Exclude<HomeTemplate, 'original'>
}

export function Hero(props: HeroProps) {
  const { t } = useTranslation()
  const mediaLink = (
    <a
      href={props.mediaWorkspaceUrl ?? MEDIA_WORKSPACE_URL}
      target='_blank'
      rel='noopener noreferrer'
    />
  )
  const startLink = (
    <Link to={props.isAuthenticated ? '/dashboard' : '/sign-up'} />
  )
  const startLabel = t('Get Started')
  const studio = props.template === 'studio' || props.template === 'papaya'
  const orbit = props.template === 'orbit'
  const startIsSecondary = studio || orbit
  let primaryLink = startLink
  let primaryLabel = startLabel
  if (studio) {
    primaryLink = mediaLink
    primaryLabel = t('Start creating')
  } else if (orbit) {
    primaryLink = <Link to='/pricing' />
    primaryLabel = t('Explore models')
  }
  const SecondaryIcon = startIsSecondary ? ArrowRight : LayoutGrid
  const descriptions = {
    cobalt: t(
      'Connect to OpenAI, Claude, Gemini and more. Manage API keys, usage and costs in one place.'
    ),
    papaya: t(
      'Create an image from a prompt or bring OpenAI, Claude and Gemini into your product with one API.'
    ),
    orbit: t(
      'Explore models, compare pricing and connect OpenAI, Claude and Gemini through one API.'
    ),
    aurora: t(
      'Connect to OpenAI, Claude, Gemini and more. Manage API keys, usage and costs in one place.'
    ),
    atlas: t(
      'Bring leading AI models into one platform. Simplify integration, manage access, and give your team room to build.'
    ),
    studio: t(
      'Create an image from a prompt or bring OpenAI, Claude and Gemini into your product with one API.'
    ),
    prism: t(
      'From model APIs to media creation, bring AI into your applications and workflows through one platform.'
    ),
  }
  return (
    <section aria-labelledby='home-title'>
      <div className='home-hero relative isolate overflow-clip px-5 sm:px-8'>
        <div aria-hidden='true' className='home-art' />
        <div className='home-stage mx-auto max-w-6xl'>
          <div className='home-hero-copy max-w-xl'>
            <Badge
              variant='outline'
              className='border-primary/20 bg-primary/5 text-primary mb-5 h-auto max-w-full gap-2 rounded-full px-3 py-1.5 whitespace-normal shadow-xs'
            >
              <span
                aria-hidden='true'
                className='bg-primary ring-primary/10 size-1.5 shrink-0 rounded-full ring-4'
              />
              {t('AI Application Infrastructure Foundation')}
            </Badge>
            <h1
              id='home-title'
              className='home-title text-[2.625rem] leading-[1.14] font-bold text-balance sm:text-6xl md:text-5xl lg:text-6xl xl:text-7xl'
            >
              {t('Unified API Gateway for')}{' '}
              <span className='text-primary mt-1 block'>
                {t('Vast Range of AI Models')}
              </span>
            </h1>
            <p className='text-muted-foreground mt-5 max-w-lg text-base leading-7 text-pretty lg:text-lg lg:leading-8'>
              {descriptions[props.template]}
            </p>
            <div className='mt-7 flex flex-wrap gap-3'>
              <Button
                role='link'
                className='home-action h-auto min-h-12 max-w-full min-w-32 gap-3 p-4 text-base whitespace-normal has-data-[icon=inline-end]:pr-4 sm:min-w-38'
                render={primaryLink}
              >
                {primaryLabel}
                <ArrowRight data-icon='inline-end' aria-hidden='true' />
              </Button>
              <Button
                role='link'
                variant='outline'
                className='home-action h-auto min-h-12 max-w-full min-w-32 gap-3 p-4 text-base whitespace-normal has-data-[icon=inline-start]:pl-4 sm:min-w-38'
                render={startIsSecondary ? startLink : <Link to='/pricing' />}
              >
                <SecondaryIcon data-icon='inline-start' aria-hidden='true' />
                {startIsSecondary ? startLabel : t('Explore models')}
              </Button>
            </div>
            <div className='text-muted-foreground mt-5 flex flex-wrap items-center gap-x-5 gap-y-1 sm:gap-x-7'>
              <Button
                role='link'
                variant='link'
                className='home-shortcut'
                render={
                  props.docsUrl.startsWith('http') ? (
                    <a
                      href={props.docsUrl}
                      target='_blank'
                      rel='noopener noreferrer'
                    />
                  ) : (
                    <Link to={props.docsUrl} />
                  )
                }
              >
                <BookOpen aria-hidden='true' />
                {t('Read the documentation')}
              </Button>
              <Button
                role='link'
                variant='link'
                className='home-shortcut'
                render={studio ? <Link to='/pricing' /> : mediaLink}
              >
                {studio ? (
                  <LayoutGrid aria-hidden='true' />
                ) : (
                  <Images aria-hidden='true' />
                )}
                {studio ? t('Explore models') : t('Media workspace')}
              </Button>
              <Button
                role='link'
                variant='link'
                className='home-shortcut'
                render={<Link to='/site-status' />}
              >
                <Brain aria-hidden='true' />
                {t('Intelligence Monitor')}
              </Button>
            </div>
          </div>
          <ProtocolPreview template={props.template} />
        </div>
      </div>
    </section>
  )
}
