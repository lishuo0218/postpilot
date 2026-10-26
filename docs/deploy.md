# 个人邮局 - 部署指南

## 1. 上传项目文件

将项目所有文件上传到服务器 `/www/wwwroot/post.lishuo.top` 目录下。

## 2. 创建数据库

登录MySQL，创建数据库：

```sql
CREATE DATABASE post_office DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

数据表会在应用首次启动时自动创建。

## 3. 配置环境变量

```bash
cd /www/wwwroot/post.lishuo.top
cp .env.example .env
```

编辑 `.env` 文件，填写实际配置：

```
DB_HOST=localhost
DB_PORT=3306
DB_USER=你的MySQL用户名
DB_PASSWORD=你的MySQL密码
DB_NAME=post_office

JWT_SECRET=随机生成一个复杂字符串
ENCRYPTION_KEY=必须是32个字符的加密密钥

PORT=2269
```

生成随机密钥的方法：

```bash
# 生成JWT_SECRET
openssl rand -base64 32

# 生成ENCRYPTION_KEY（必须是32字符）
openssl rand -hex 16
```

## 4. 安装依赖

```bash
cd /www/wwwroot/post.lishuo.top
npm install --production
```

## 5. 使用PM2启动

```bash
# 如果未安装PM2
npm install -g pm2

# 启动应用
cd /www/wwwroot/post.lishuo.top
pm2 start ecosystem.config.js

# 设置开机自启
pm2 save
pm2 startup
```

常用PM2命令：

```bash
pm2 status          # 查看状态
pm2 logs post-office # 查看日志
pm2 restart post-office # 重启
pm2 stop post-office    # 停止
```

## 6. 配置Nginx反向代理

在现有Nginx配置中添加反向代理。编辑Nginx配置文件，在 `server` 块中添加以下内容：

```nginx
# 在 server { ... } 块内添加

# API和前端路由反向代理到Node.js
location / {
    proxy_pass http://127.0.0.1:2269;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_connect_timeout 60s;
    proxy_read_timeout 120s;
    proxy_send_timeout 60s;
}
```

**注意**：添加此location块后，需要删除或注释掉原有的 `root` 指令和静态文件处理规则，因为所有请求都将由Node.js处理。

修改完成后：

```bash
# 测试Nginx配置
nginx -t

# 重新加载Nginx
nginx -s reload
```

## 7. 验证部署

访问 `https://post.lishuo.top/`，首次访问会显示初始化页面，创建管理员账号后即可使用。
