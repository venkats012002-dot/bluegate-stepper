import { BluegateBar } from '@/components/bluegate-bar';
import { Stepper } from '@/components/stepper';

export default function Page() {
  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        justifyContent: 'center',
        backgroundColor: '#0A0A0A',
      }}
    >
      <div
        style={{
          alignItems: 'center',
          backgroundColor: '#0A0A0A',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          fontSynthesis: 'none',
          justifyContent: 'center',
          MozOsxFontSmoothing: 'grayscale',
          overflow: 'clip',
          paddingInline: '96px',
          WebkitFontSmoothing: 'antialiased',
          width: '1440px',
        }}
      >
        <div
          style={{
            alignItems: 'center',
            alignSelf: 'stretch',
            borderColor: '#2E2E2E',
            borderStyle: 'solid',
            borderWidth: '1px',
            boxSizing: 'border-box',
            display: 'flex',
            flexDirection: 'column',
            flexShrink: 0,
            gap: '48px',
            height: '100vh',
            justifyContent: 'center',
            overflow: 'clip',
            paddingBlock: '48px',
            paddingInline: 0,
          }}
        >
          <BluegateBar width={270} height={282} />
          <Stepper />
        </div>
      </div>
    </div>
  );
}
