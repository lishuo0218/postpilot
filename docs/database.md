# 个人邮局 - 数据库结构文档

## 数据库名称: `post_office`

### 1. users 表 - 用户信息

| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| id | INT | PRIMARY KEY, AUTO_INCREMENT | 用户ID |
| username | VARCHAR(50) | NOT NULL, UNIQUE | 用户名 |
| password_hash | VARCHAR(255) | NOT NULL | bcrypt加密后的密码 |
| created_at | TIMESTAMP | DEFAULT CURRENT_TIMESTAMP | 创建时间 |

### 2. smtp_configs 表 - SMTP服务器配置

| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| id | INT | PRIMARY KEY, AUTO_INCREMENT | 配置ID |
| user_id | INT | NOT NULL, FOREIGN KEY → users(id) | 所属用户ID |
| name | VARCHAR(100) | NOT NULL | 配置名称（如：QQ邮箱） |
| host | VARCHAR(255) | NOT NULL | SMTP服务器地址 |
| port | INT | NOT NULL, DEFAULT 465 | SMTP端口 |
| username | VARCHAR(255) | NOT NULL | SMTP用户名（邮箱地址） |
| password_encrypted | TEXT | NOT NULL | AES-256-CBC加密后的密码 |
| encryption_iv | VARCHAR(64) | NOT NULL | 加密使用的初始化向量 |
| secure | TINYINT(1) | DEFAULT 1 | 是否使用SSL/TLS |
| is_default | TINYINT(1) | DEFAULT 0 | 是否为默认配置 |
| created_at | TIMESTAMP | DEFAULT CURRENT_TIMESTAMP | 创建时间 |
| updated_at | TIMESTAMP | DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP | 更新时间 |

### 3. email_logs 表 - 邮件发送记录

| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| id | INT | PRIMARY KEY, AUTO_INCREMENT | 记录ID |
| user_id | INT | NOT NULL, FOREIGN KEY → users(id) | 发送用户ID |
| smtp_config_id | INT | FOREIGN KEY → smtp_configs(id) | 使用的SMTP配置ID |
| from_email | VARCHAR(255) | | 发件人地址 |
| to_email | TEXT | NOT NULL | 收件人地址 |
| cc_email | TEXT | | 抄送地址 |
| bcc_email | TEXT | | 密送地址 |
| subject | VARCHAR(500) | | 邮件主题 |
| body_text | LONGTEXT | | 纯文本正文 |
| body_html | LONGTEXT | | HTML正文 |
| status | ENUM('success', 'failed') | NOT NULL | 发送状态 |
| error_message | TEXT | | 错误信息（失败时记录） |
| sent_at | TIMESTAMP | DEFAULT CURRENT_TIMESTAMP | 发送时间 |

### 4. email_templates 表 - 邮件模板

| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| id | INT | PRIMARY KEY, AUTO_INCREMENT | 模板ID |
| user_id | INT | NOT NULL, FOREIGN KEY → users(id) | 所属用户ID |
| name | VARCHAR(100) | NOT NULL | 模板名称 |
| subject | VARCHAR(500) | DEFAULT NULL | 默认主题 |
| html_content | LONGTEXT | NOT NULL | 模板HTML内容 |
| created_at | TIMESTAMP | DEFAULT CURRENT_TIMESTAMP | 创建时间 |
| updated_at | TIMESTAMP | DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP | 更新时间 |

### 5. contact_groups 表 - 联系人分组

| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| id | INT | PRIMARY KEY, AUTO_INCREMENT | 分组ID |
| user_id | INT | NOT NULL, FOREIGN KEY → users(id) | 所属用户ID |
| name | VARCHAR(100) | NOT NULL | 分组名称 |
| created_at | TIMESTAMP | DEFAULT CURRENT_TIMESTAMP | 创建时间 |

### 6. contacts 表 - 联系人

| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| id | INT | PRIMARY KEY, AUTO_INCREMENT | 联系人ID |
| user_id | INT | NOT NULL, FOREIGN KEY → users(id) | 所属用户ID |
| name | VARCHAR(100) | NOT NULL | 联系人姓名 |
| email | VARCHAR(255) | NOT NULL | 邮箱地址 |
| phone | VARCHAR(50) | DEFAULT NULL | 手机号 |
| company | VARCHAR(200) | DEFAULT NULL | 公司名称 |
| notes | TEXT | DEFAULT NULL | 备注 |
| group_id | INT | DEFAULT NULL, FOREIGN KEY → contact_groups(id) | 所属分组ID |
| created_at | TIMESTAMP | DEFAULT CURRENT_TIMESTAMP | 创建时间 |
| updated_at | TIMESTAMP | DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP | 更新时间 |

## 安全说明

- 用户密码使用 bcrypt 算法加密存储，不可逆
- SMTP密码使用 AES-256-CBC 对称加密存储，密钥通过环境变量 `ENCRYPTION_KEY` 配置
- `ENCRYPTION_KEY` 必须为32个字符长度
- 每条SMTP密码记录使用独立的随机IV（初始化向量），防止密文分析攻击
- 删除用户时，关联的SMTP配置和发送记录会级联删除
