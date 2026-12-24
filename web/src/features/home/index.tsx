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
import '@/styles/home.css'
import '@/styles/home-themes.css'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { PublicLayout } from '@/components/layout'
import { Footer } from '@/components/layout/components/footer'
import { LoadingState } from '@/components/loading-state'
import { RichContent } from '@/components/rich-content'
import { useTheme } from '@/context/theme-provider'
import { useMediaQuery } from '@/hooks/use-media-query'
import { useStatus } from '@/hooks/use-status'
import { toIntlLocale } from '@/i18n/languages'
import { isLikelyHtml } from '@/lib/content-format'
import { resolveCustomMenuPageUrl } from '@/lib/custom-menu-pages'
import { ROLE } from '@/lib/roles'
import { isValidHttpsLink } from '@/lib/system-branding'
import { useAuthStore } from '@/stores/auth-store'

import { CTA, Features, Hero, HowItWorks, Stats } from './components'
import { attachHomeMotion } from './components/home-motion'
import { TemplatePicker } from './components/template-picker'
import {
  MEDIA_WORKSPACE_URL,
  isHomeTemplate,
  isSiteTheme,
  type HomeTemplate,
} from './constants'
import { useHomePageContent } from './hooks'
import { OriginalHome } from './original'

export function Home() {
  const { i18n, t } = useTranslation()
  const reduceMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const [preview, setPreview] = useState<HomeTemplate | null>(null)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const { resolvedTheme } = useTheme()
  const { status } = useStatus()
  const { auth } = useAuthStore()
  const isRoot = auth.user?.role === ROLE.SUPER_ADMIN
  const saved = isHomeTemplate(status?.homepage_template)
    ? status.homepage_template
    : 'original'
  const template = isRoot && preview ? preview : saved
  const teamsFirst = template === 'atlas' || template === 'cobalt'
  const inquiryLink = isValidHttpsLink(status?.partnership_link)
    ? status.partnership_link
    : undefined
  const mediaWorkspaceUrl = isValidHttpsLink(status?.media_workspace_link)
    ? resolveCustomMenuPageUrl(status.media_workspace_link)
    : undefined
  const teams = <Stats inquiryLink={inquiryLink} />
  const docsUrl =
    (status?.docs_link as string | undefined) || 'https://docs.newapi.pro'
  const isAuthenticated = !!auth.user
  const { content, isLoaded, isUrl } = useHomePageContent()

  const syncIframePreferences = useCallback(() => {
    try {
      iframeRef.current?.contentWindow?.postMessage(
        { themeMode: resolvedTheme },
        '*'
      )
      iframeRef.current?.contentWindow?.postMessage(
        { lang: i18n.language },
        '*'
      )
    } catch {
      // Cross-origin frames may reject access while navigating.
    }
  }, [i18n.language, resolvedTheme])

  useEffect(() => {
    if (isUrl) {
      syncIframePreferences()
    }
  }, [isUrl, syncIframePreferences])

  if (!isLoaded) {
    return (
      <PublicLayout showMainContainer={false}>
        <main aria-busy='true'>
          <LoadingState variant='page' />
        </main>
      </PublicLayout>
    )
  }

  if (content) {
    if (isUrl) {
      return (
        <PublicLayout showMainContainer={false}>
          {/*
            allow-top-navigation-by-user-activation: the custom home page URL is
            admin-configured (trusted); this lets its target="_top" nav/menu links
            navigate the top-level window on user click. The default sandbox blocks
            this on desktop, while some mobile browsers allow it via allow-popups,
            causing inconsistent behavior. This token only permits user-activated
            top-level navigation and does NOT grant same-origin access.
          */}
          <iframe
            ref={iframeRef}
            src={content}
            className='h-screen w-full border-none'
            title={t('Custom Home Page')}
            sandbox='allow-forms allow-popups allow-popups-to-escape-sandbox allow-scripts allow-top-navigation-by-user-activation'
            onLoad={syncIframePreferences}
          />
        </PublicLayout>
      )
    }

    const contentIsHtml = isLikelyHtml(content)

    if (contentIsHtml) {
      return (
        <PublicLayout showMainContainer={false}>
          <RichContent
            mode='html'
            htmlVariant='isolated'
            content={content}
            className='custom-home-content'
          />
        </PublicLayout>
      )
    }

    return (
      <PublicLayout>
        <div className='mx-auto max-w-6xl px-4 py-8'>
          <RichContent
            mode='markdown'
            content={content}
            className='custom-home-content'
          />
        </div>
      </PublicLayout>
    )
  }

  return (
    <PublicLayout
      showMainContainer={false}
      headerProps={{
        className: template === 'orbit' ? 'home-header-orbit' : undefined,
        templateControl: isRoot && (
          <TemplatePicker
            value={template}
            saved={saved}
            onPreview={setPreview}
          />
        ),
      }}
    >
      <main
        key={template}
        ref={reduceMotion ? undefined : attachHomeMotion}
        data-template={template}
        data-site-theme={isSiteTheme(template) || undefined}
        className={template === 'original' ? 'home-original' : 'home-page'}
        lang={toIntlLocale(i18n.resolvedLanguage || i18n.language)}
      >
        {template === 'original' ? (
          <OriginalHome isAuthenticated={isAuthenticated} />
        ) : (
          <>
            <Hero
              template={template}
              isAuthenticated={isAuthenticated}
              docsUrl={docsUrl}
              mediaWorkspaceUrl={mediaWorkspaceUrl}
            />
            {teamsFirst && teams}
            <Features mediaWorkspaceUrl={mediaWorkspaceUrl} />
            {!teamsFirst && teams}
            <HowItWorks docsUrl={docsUrl} />
            <CTA isAuthenticated={isAuthenticated} />
          </>
        )}
      </main>
      {template === 'original' ? (
        <Footer />
      ) : (
        <Footer
          className='home-footer'
          columns={[
            {
              title: t('Products'),
              links: [
                { text: t('Console'), href: '/dashboard' },
                { text: t('Model Square'), href: '/pricing' },
                {
                  text: t('Media workspace'),
                  href: mediaWorkspaceUrl ?? MEDIA_WORKSPACE_URL,
                },
              ],
            },
            {
              title: t('Resources'),
              links: [
                { text: t('Read the documentation'), href: docsUrl },
                { text: t('Site status'), href: '/site-status' },
                { text: t('About'), href: '/about' },
              ],
            },
          ]}
        />
      )}
    </PublicLayout>
  )
}
