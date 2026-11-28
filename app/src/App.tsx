// 앱 셸: 위에 붙은 평범한 바 + 화면 전환 (라이브러리 ↔ 처리 중). 아직 없는 화면은 메뉴에도 안 보인다 (P7)
import { useState } from 'react'
import type { Lecture } from '@/lib/api'
import { Library } from '@/screens/Library'
import { Processing } from '@/screens/Processing'

type View = { name: 'library' } | { name: 'job'; lecture: Lecture; job: number }

export default function App() {
  const [view, setView] = useState<View>({ name: 'library' })

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex h-10 shrink-0 items-center border-b bg-surface px-4">
        <button className="font-semibold" onClick={() => setView({ name: 'library' })}>
          lecnote
        </button>
      </header>
      <main className="min-h-0 flex-1 overflow-auto">
        {view.name === 'library' && <Library onOpen={(lecture, job) => job && setView({ name: 'job', lecture, job })} />}
        {view.name === 'job' && (
          <Processing
            key={view.job}
            lecture={view.lecture}
            job={view.job}
            onBack={() => setView({ name: 'library' })}
            onRetry={(job) => setView({ ...view, job })}
          />
        )}
      </main>
    </div>
  )
}
