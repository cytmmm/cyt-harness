import { checkKind } from '../agent/acceptance.js';
import { checkWrite } from '../personal/rules.js';
import { planCommand, authorizeLaunch } from '../tools/commandPolicy.js';
import type { PermissionRequest, ToolContext } from '../tools/buildTool.js';
import type { ToolHook } from './registry.js';

export const permissionHook: ToolHook = {
  name: 'checkPermission',
  run({ tool, input, context }) {
    if (!tool.checkPermission(context)) throw new Error('没有执行权限 · ' + tool.name);
    if (context.delivery?.required.readOnly && ['writeFile', 'editFile'].includes(tool.name)) throw new Error('本次任务只读，禁止写入');
    checkWrite(tool.name, input, context);
    if (tool.name === 'memoryWrite' && context.candidate) throw new Error('候选偏好需要用户确认');
    const request: PermissionRequest = { name: tool.name, input, workspace: context.workspace, actor: context.actor };
    const method = (input as { method?: unknown } | null)?.method ?? 'GET';
    const writes = tool.name === 'httpRequest' && method !== 'GET' && method !== 'HEAD';
    if (writes) request.reason = '将向外部服务发送请求，可能修改远程数据。';
    const desktop = tool.name === 'desktopControl';
    const action = (input as { action?: unknown } | null)?.action;
    const confirmDesktop = desktop && action !== 'status' && action !== 'unwatch';
    if (confirmDesktop) {
      request.reason = action === 'watch' ? '持续截取微信窗口并用本地 OCR 检查已指定会话。新增可见文字显示在终端。用 /desktop unwatch 停止。' :
        action === 'draft' ? '在本机截取微信窗口，核对会话、填写并复核草稿，不按发送键。' :
        action === 'setText' ? '将替换指定输入框的全部内容。' :
        action === 'inspect' || action === 'list' ? '读取应用信息，模型调用时会将结果传给当前模型。' :
        '将在 Mac 上执行一次桌面操作。';
    }
    const path = (input as { path?: string } | null)?.path;
    const uncertain = context.delivery?.needsConfirmation(tool.name, path);
    const decision = context.permission ? context.permission(request) : 'allow';
    if (decision !== 'allow' && decision !== 'ask') throw new Error('没有执行权限 · ' + tool.name);
    if (!uncertain && confirmDesktop && action !== 'draft' && action !== 'watch' && decision === 'allow' && context.profile) {
      const profile = context.profile;
      const app = action === 'list' ? null : (input as { app?: unknown } | null)?.app;
      if (app === null || (typeof app === 'string' && app.trim())) {
        const scope = app === null ? null : app.trim();
        if (profile.desktopGrants().includes(scope)) return true;
        request.always = {
          label: scope === null ? '列出运行应用' : scope + ' 的打开、查看、点击和填字',
          save: () => profile.allowDesktop(scope),
        };
      }
    }
    const command = tool.name === 'executeCommand' || tool.name === 'backgroundRun';
    if (command && context.delivery?.required.skipTests) {
      const request = input as { command: string; args?: string[] };
      if (checkKind([request.command, ...request.args ?? []]) === 'test') throw new Error('本次任务禁止运行测试');
    }
    const plan = command ? planCommand(input, context) : undefined;
    if (plan) {
      request.workspace = plan.workspace;
      request.reason = plan.reason;
      if (plan.reason && decision !== 'ask') {
        request.grantKey = JSON.stringify([plan.mode, plan.workspace, context.actor ?? 'lead', tool.name, input]);
      }
    }
    function authorize(allowed: boolean) {
      if (allowed === true && plan) authorizeLaunch(context, plan);
      return allowed;
    }
    if (uncertain) {
      delete request.grantKey;
      request.reason = '中断时此操作的结果不确定。核对当前状态后确认是否再次执行。' + (request.reason ?? '');
    }
    if (!uncertain && decision === 'allow' && !plan?.reason && !writes && !confirmDesktop) return authorize(true);
    if (!context.approve) throw new Error('需要用户确认 · ' + tool.name + (command ? '，请在交互终端审批或配置 HARNESS_COMMANDS' : ''));
    const allowed = context.approve(request);
    return allowed instanceof Promise ? allowed.then(authorize) : authorize(allowed);
  },
};
