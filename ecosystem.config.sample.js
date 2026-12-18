// PM2 进程管理配置示例
// 使用方式：cp ecosystem.config.sample.js ecosystem.config.js 后按实际情况修改
module.exports = {
  apps: [{
    name: 'postpilot',
    script: 'apps/server/src/app.js',
    // 部署路径，按服务器实际目录修改
    cwd: '/opt/postpilot',
    instances: 1,
    autorestart: true,
    watch: false,
    max_memory_restart: '200M',
    env: {
      NODE_ENV: 'production'
    },
    error_file: './logs/postpilot-error.log',
    out_file: './logs/postpilot-out.log',
    log_date_format: 'YYYY-MM-DD HH:mm:ss',
    merge_logs: true
  }]
};
