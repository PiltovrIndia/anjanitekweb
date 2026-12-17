'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import Biscuits from 'universal-cookie'
import Image from 'next/image'

import { AppSidebar } from '@/app/components/app-sidebar'
import { SidebarInset, SidebarProvider, useSidebar } from '@/app/components/ui/sidebar'
import { Button } from '@/app/components/ui/button'
import { Toaster } from '@/app/components/ui/toaster'

const biscuits = new Biscuits()

function NavigationToggle() {
  const { toggleSidebar, isMobile, openMobile, open } = useSidebar()
  const expanded = isMobile ? openMobile : open

  return (
    <Button variant="ghost" size="icon" className="size-9" onClick={toggleSidebar}
      aria-label={expanded ? 'Close navigation' : 'Open navigation'} aria-expanded={expanded}
      title={expanded ? 'Close navigation' : 'Open navigation'}>
      <Image src="/anjani_logo.webp" alt="" width={32} height={32} className="size-8 object-contain" />
    </Button>
  )
}

export default function CampusLayout({ children }) {
  const router = useRouter()
  const [userData, setUserData] = useState(null)
  const [isReady, setIsReady] = useState(false)

  useEffect(() => {
    const cookieValue = biscuits.get('sc_user_detail')

    if (!cookieValue) {
      router.replace('/?session=expired')
      return
    }

    try {
      const parsedUser = JSON.parse(decodeURIComponent(cookieValue))
      setUserData(parsedUser)
      setIsReady(true)
    } catch {
      biscuits.remove('sc_user_detail', { path: '/' })
      router.replace('/?session=expired')
    }
  }, [router])

  useEffect(() => {
    if (!isReady) return

    const checkSession = () => {
      if (!biscuits.get('sc_user_detail')) {
        setIsReady(false)
        setUserData(null)
        router.replace('/?session=expired')
      }
    }

    window.addEventListener('focus', checkSession)
    document.addEventListener('visibilitychange', checkSession)
    return () => {
      window.removeEventListener('focus', checkSession)
      document.removeEventListener('visibilitychange', checkSession)
    }
  }, [isReady, router])

  const showSidebar = userData?.role && userData.role !== 'Student'

  if (!isReady || !userData) {
    return null
  }

  return (
    <SidebarProvider defaultOpen={false}>
      {showSidebar ? <AppSidebar userData={userData} /> : null}
      <SidebarInset>
        <div className='campus-page-shell'>
          {showSidebar ? (
            <div className='campus-sidebar-toggle'>
              <NavigationToggle />
            </div>
          ) : null}
          <div className='campus-page-content contents'>{children}</div>
          <Toaster />
        </div>
      </SidebarInset>
    </SidebarProvider>
  )
}
