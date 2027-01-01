import React from 'react'

/** 在布局测量前安装终端样式。切换明暗时原位更新，避免改变主题与面板的级联顺序。 */
function TerminalSheet({ children }) {
  const [sheet] = React.useState(() => new CSSStyleSheet())
  React.useInsertionEffect(() => {
    sheet.replaceSync(children)
  }, [sheet, children])
  React.useInsertionEffect(() => {
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
    return () => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((item) => item !== sheet)
    }
  }, [sheet])
  return null
}

/** 只接管独立包中由 JSX 生成的纯文本样式，不修改 React 或宿主 DOM 接口。 */
export function nexusElement(type, props, ...children) {
  if (type === 'style' && !props && children.length === 1 && typeof children[0] === 'string') {
    return React.createElement(TerminalSheet, null, children[0])
  }
  return React.createElement(type, props, ...children)
}
