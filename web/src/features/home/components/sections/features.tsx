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
import { ArrowUpRight, Braces, Aperture } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { AnimateInView } from '@/components/animate-in-view'
import { CopyButton } from '@/components/copy-button'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ENDPOINT_TYPES } from '@/features/pricing/constants'

import { MEDIA_WORKSPACE_ID, MEDIA_WORKSPACE_URL } from '../../constants'
import { HeroTerminalDemo } from '../hero-terminal-demo'

export function Features(props: { mediaWorkspaceUrl?: string }) {
  const { t } = useTranslation()
  const scenes = [
    {
      id: 'lake',
      label: t('Alpine lake'),
      prompt: t(
        'A white sailboat on a violet lake at sunset, layers of pine forests and mountains, vintage travel poster.'
      ),
    },
    {
      id: 'dunes',
      label: t('Desert sunrise'),
      prompt: t(
        'Striped balloons above red dunes at sunrise, warm orange light, layered paper cutout illustration.'
      ),
    },
    {
      id: 'city',
      label: t('Coastal city'),
      prompt: t(
        'An orange train crossing a teal skyline on a curved viaduct, retro illustration with a grainy texture.'
      ),
    },
  ]
  return (
    <section
      className='home-services mx-auto grid max-w-7xl gap-6 px-5 py-10 sm:px-8 lg:grid-cols-2 lg:px-16 lg:py-14'
      aria-label={t('Our services')}
    >
      <AnimateInView className='home-workbench min-w-0 scroll-mt-20'>
        <section
          id='home-api-example'
          className='flex h-full scroll-mt-20 flex-col'
          aria-labelledby='home-api-heading'
        >
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <h2
              id='home-api-heading'
              className='flex items-center gap-3 text-2xl font-semibold'
            >
              <Braces className='text-primary' aria-hidden='true' />
              {t('Multi-model APIs')}
            </h2>
            <Button
              role='link'
              variant='link'
              className='p-0'
              render={<Link to='/pricing' />}
            >
              {t('Explore models')}
              <ArrowUpRight aria-hidden='true' />
            </Button>
          </div>
          <p className='text-muted-foreground mt-2 mb-5 text-sm leading-6'>
            {t('Switch protocols to see and copy a complete API request.')}
          </p>
          <HeroTerminalDemo
            embedded
            className='home-code flex flex-1 flex-col'
          />
        </section>
      </AnimateInView>
      <AnimateInView delay={100} className='home-workbench min-w-0'>
        <section
          id={MEDIA_WORKSPACE_ID}
          className='scroll-mt-20'
          aria-labelledby='home-media-heading'
        >
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <h2
              className='flex items-center gap-3 text-2xl font-semibold'
              id='home-media-heading'
            >
              <Aperture className='text-primary' aria-hidden='true' />
              {t('Media workspace')}
            </h2>
            {!props.mediaWorkspaceUrl && (
              <Button
                role='link'
                variant='outline'
                render={
                  <a
                    href={MEDIA_WORKSPACE_URL}
                    target='_blank'
                    rel='noopener noreferrer'
                  />
                }
              >
                {t('Start creating')}
                <ArrowUpRight aria-hidden='true' />
              </Button>
            )}
            <Button
              role='link'
              variant='link'
              className='p-0'
              render={
                props.mediaWorkspaceUrl ? (
                  <a href={props.mediaWorkspaceUrl} />
                ) : (
                  <Link
                    to='/pricing'
                    search={{ endpointType: ENDPOINT_TYPES.IMAGE_GENERATION }}
                  />
                )
              }
            >
              {props.mediaWorkspaceUrl
                ? t('Start creating')
                : t('Explore image models')}
              <ArrowUpRight aria-hidden='true' />
            </Button>
          </div>
          <p className='text-muted-foreground mt-2 mb-5 text-sm leading-6'>
            {props.mediaWorkspaceUrl
              ? t('Pick a scene and copy its prompt to try in the workspace.')
              : t(
                  'Pick a scene and copy its prompt to try with an image model.'
                )}
          </p>
          <Tabs defaultValue='lake' className='gap-3'>
            <TabsList
              className='w-full group-data-horizontal/tabs:h-auto'
              aria-label={t('Creative content')}
            >
              {scenes.map((scene) => (
                <TabsTrigger
                  key={scene.id}
                  value={scene.id}
                  className='h-auto min-h-9 text-xs whitespace-normal'
                >
                  {scene.label}
                </TabsTrigger>
              ))}
            </TabsList>
            {scenes.map((scene) => (
              <TabsContent key={scene.id} value={scene.id}>
                <div className='overflow-hidden rounded-xl'>
                  <img
                    className='landing-animate-fade-in aspect-[2.25] w-full object-cover motion-safe:transition-transform motion-safe:duration-700 motion-safe:hover:scale-105'
                    loading='lazy'
                    width={1440}
                    height={800}
                    src={`/images/home/${scene.id}.webp`}
                    alt={scene.label}
                  />
                </div>
                <div className='mt-4 flex items-center gap-4'>
                  <p className='text-muted-foreground flex-1 text-sm leading-6'>
                    {scene.prompt}
                  </p>
                  <CopyButton
                    value={scene.prompt}
                    variant='outline'
                    aria-label={t('Copy prompt')}
                    tooltip={t('Copy prompt')}
                  />
                </div>
              </TabsContent>
            ))}
          </Tabs>
        </section>
      </AnimateInView>
    </section>
  )
}
