/**
 * 页面开发中占位
 *
 * 第一阶段骨架使用，后续阶段逐页替换为实际功能。
 */

import { PageHeader } from './PageHeader';
import { EmptyState } from './EmptyState';
import { Card } from './Card';

export function ComingSoon({ title, description, icon = 'file' }) {
  return (
    <>
      <PageHeader title={title} description={description} />
      <Card>
        <EmptyState
          icon={icon}
          title="页面开发中"
          description="此页面将在后续阶段迁移完成。当前为第一阶段骨架，已具备路由、鉴权与布局能力。"
        />
      </Card>
    </>
  );
}
