import { api } from '../../api/client.js'

export function isZipWorkflowFile(file: File): boolean {
  return file.type === 'application/zip' || /\.(?:cwb\.)?zip$/i.test(file.name)
}

export async function importWorkflowFiles(
  files: readonly File[],
  successPrefix = '已导入',
): Promise<string[]> {
  const okList: string[] = []
  const failList: string[] = []
  for (const file of files) {
    try {
      if (isZipWorkflowFile(file)) {
        okList.push((await api.importWorkflowBundle(file)).workflowId)
      } else {
        const res = await api.importWorkflowFile(file, { name: file.name.replace(/\.(png|json)$/i, '') })
        okList.push(res.workflowId)
      }
    } catch (err) {
      failList.push(`${file.name}：${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return [
    ...(okList.length > 0 ? [`${successPrefix} ${okList.length} 份：${okList.join('、')}`] : []),
    ...(failList.length > 0 ? [`失败 ${failList.length} 份：`, ...failList] : []),
  ]
}
