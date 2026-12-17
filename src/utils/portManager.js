function matchesProcessName(processName, candidate) {
  if (!processName || !candidate) return false;
  const p = processName.toLowerCase();
  const c = candidate.toLowerCase();
  // Exact, or basename of a path (handle both / and \ separators).
  if (p === c) return true;
  if (p.split(/[\\/]/).pop() === c) return true;
  // Whole-token match on STRUCTURAL separators only (path, dot) so reverse-DNS /
  // bundle / suffixed names match their service token: 'com.docker.backend' ->
  // 'docker', 'redis.exe' -> 'redis'. We deliberately do NOT split on '-', '_',
  // or whitespace, so arbitrary user names like 'my-redis-tool' / 'initdb' do
  // NOT match 'redis' / 'init'.
  return p.split(/[\\/.]+/).filter(Boolean).includes(c);
}

function parseValidPid(pid) {
  if (typeof pid === 'number') {
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  }
  if (typeof pid === 'string') {
    const trimmed = pid.trim();
    if (!/^[1-9]\d*$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function parseValidPort(port) {
  if (typeof port === 'number') {
    return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
  }
  if (typeof port === 'string') {
    const trimmed = port.trim();
    if (!/^[1-9]\d*$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : null;
  }
  return null;
}

function execFileAsync(file, args = [], options = {}) {
  const { execFile } = require('child_process');
  const { promisify } = require('util');
  const execFilePromisified = promisify(execFile);
  return execFilePromisified(file, args, options);
}

// PortManager implementation for handling port operations
class PortManager {
  constructor() {
    this.protectedProcesses = [];
    this.ports = [];
  }
  
  setProtectedProcesses(processes) {
    this.protectedProcesses = processes.map(p => p.toLowerCase());
  }
  
  addProtectedProcesses(processes) {
    processes.forEach(p => {
      const lower = p.toLowerCase();
      if (!this.protectedProcesses.includes(lower)) {
        this.protectedProcesses.push(lower);
      }
    });
  }
  
  removeProtectedProcess(process) {
    const index = this.protectedProcesses.indexOf(process.toLowerCase());
    if (index > -1) {
      this.protectedProcesses.splice(index, 1);
    }
  }
  
  isProtected(process) {
    if (!process) return false;
    return this.protectedProcesses.some(protectedName => matchesProcessName(process, protectedName));
  }
  
  async getAllPorts() {
    try {
      if (process.platform === 'darwin' || process.platform === 'linux') {
        // First check if lsof is available
        try {
          await execFileAsync('which', ['lsof']);
        } catch (cmdError) {
          return { 
            ports: [], 
            error: 'Command not found',
            errorType: 'COMMAND_NOT_FOUND',
            userMessage: 'lsof command not found. Please install it to use PortCleaner.'
          };
        }
        
        try {
          // First try to run lsof without sudo
          let lsofTest = '';
          try {
            const { stdout } = await execFileAsync('lsof', ['-i', '-P', '-n'], {
              maxBuffer: 1024 * 1024 * 10
            });
            lsofTest = stdout || '';
          } catch (err) {
            if (err && typeof err.stdout === 'string' && err.stdout.length > 0) {
              lsofTest = err.stdout;
            } else if (err && err.code === 1) {
              lsofTest = '';
            } else {
              throw err;
            }
          }
          
          // Filter for LISTEN ports in JS
          const lines = lsofTest.split('\n').filter(line => line.includes('LISTEN'));
          
          // If we got some results, return them
          if (lines.length > 0) {
            const ports = this.parseMacPorts(lines.join('\n'));
            return await this._resolveProcessNames(ports);
          }
          
          // If no results, it might be a permission issue
          // Try to at least get user-accessible ports
          try {
            const username = process.env.USER || require('os').userInfo().username;
            if (username) {
              let userPortsOut = '';
              try {
                const { stdout } = await execFileAsync('lsof', ['-i', '-P', '-n', '-u', username], {
                  maxBuffer: 1024 * 1024 * 10
                });
                userPortsOut = stdout || '';
              } catch (err) {
                if (err && typeof err.stdout === 'string') {
                  userPortsOut = err.stdout;
                }
              }
              
              const userLines = userPortsOut.split('\n').filter(line => line.includes('LISTEN'));
              if (userLines.length > 0) {
                const ports = this.parseMacPorts(userLines.join('\n'));
                await this._resolveProcessNames(ports);
                // Add a flag to indicate limited results
                return {
                  ports: ports,
                  limited: true,
                  userMessage: 'Showing user-accessible ports only. Run with sudo for all ports.'
                };
              }
            }
          } catch (e) {
            // Ignore this error and continue
          }
          
          // No ports found at all
          return [];
          
        } catch (lsofError) {
          console.warn('lsof error:', lsofError.message);
          
          // Try basic netstat as fallback
          try {
            const { stdout: netstatOut } = await execFileAsync('netstat', ['-an'], {
              maxBuffer: 1024 * 1024 * 10
            });
            
            if (netstatOut && netstatOut.trim()) {
              // Parse netstat output (simplified)
              const ports = [];
              const lines = netstatOut.split('\n').filter(line => line.includes('LISTEN'));
              lines.forEach(line => {
                const match = line.match(/[\.\:]\s*(\d+)\s+.*LISTEN/);
                if (match) {
                  ports.push({
                    port: parseInt(match[1], 10),
                    pid: 0,
                    process: 'Unknown',
                    user: 'Unknown',
                    protected: false,
                    killable: false
                  });
                }
              });
              
              if (ports.length > 0) {
                return {
                  ports: ports,
                  limited: true,
                  userMessage: 'Limited port information available. Run with administrator privileges for full details.'
                };
              }
            }
          } catch (netstatError) {
            console.warn('netstat fallback also failed:', netstatError.message);
          }
          
          // If everything fails, return permission error
          return { 
            ports: [], 
            error: 'Permission denied',
            errorType: 'PERMISSION_DENIED',
            userMessage: 'Unable to scan ports. Administrator privileges may be required.'
          };
        }
      } else if (process.platform === 'win32') {
        const { stdout } = await execFileAsync('netstat', ['-ano'], { maxBuffer: 1024 * 1024 * 10 });
        const ports = this.parseWindowsPorts(stdout);
        return await this._resolveWindowsProcessNames(ports);
      }
      
      return { ports: [], error: 'Unsupported platform' };
    } catch (error) {
      console.error('Port scan error:', error);
      return { 
        ports: [], 
        error: error.message,
        errorType: 'UNKNOWN_ERROR',
        userMessage: 'Unable to retrieve port information. Please check your system permissions.'
      };
    }
  }
  
  parseMacPorts(output) {
    const lines = output.split('\n').filter(line => line.trim());
    const ports = [];
    
    lines.forEach(line => {
      const parts = line.split(/\s+/);
      if (parts.length >= 9) {
        const command = parts[0];
        const pid = parseInt(parts[1]);
        const user = parts[2];
        const name = parts[8];
        
        // Extract port number
        const portMatch = name.match(/:(\d+)/);
        if (portMatch) {
          const port = parseInt(portMatch[1]);
          ports.push({
            port,
            pid,
            command,
            process: command,
            user,
            protected: this.isProtected(command),
            killable: !this.isProtected(command),
            uiHint: this.isProtected(command) ? 'Protected Process' : ''
          });
        }
      }
    });
    
    return ports;
  }

  async _resolveProcessNames(ports) {
    if (!ports || ports.length === 0) return ports;

    try {
      const { stdout } = await execFileAsync('ps', ['-axo', 'pid=,%cpu=,rss=,comm='], {
        maxBuffer: 1024 * 1024 * 10
      });
      const pidMap = new Map();

      stdout.split('\n').forEach(line => {
        const trimmed = line.trim();
        if (!trimmed) return;
        const match = trimmed.match(/^(\d+)\s+([0-9.]+)\s+(\d+)\s+(.+)$/);
        if (match) {
          const pid = parseInt(match[1], 10);
          const cpu = match[2];
          const rssKb = parseInt(match[3], 10);
          const comm = match[4].trim();
          const basename = comm.split(/[\\/]/).pop();
          pidMap.set(pid, {
            basename,
            cpu,
            memory: `${Math.round(rssKb / 1024)} MB`
          });
        }
      });

      ports.forEach(port => {
        if (pidMap.has(port.pid)) {
          const info = pidMap.get(port.pid);
          port.command = info.basename;
          port.process = info.basename;
          port.protected = this.isProtected(info.basename);
          port.killable = !port.protected;
          port.uiHint = port.protected ? 'Protected Process' : '';
          port.cpu = info.cpu;
          port.memory = info.memory;
        }
      });
    } catch (error) {
      console.warn('ps command failed:', error.message);
    }

    return ports;
  }

  async _resolveWindowsProcessNames(ports) {
    if (!ports || ports.length === 0) return ports;

    try {
      const { stdout } = await execFileAsync('tasklist', ['/FO', 'CSV', '/NH'], {
        maxBuffer: 1024 * 1024 * 10
      });
      const pidMap = new Map();

      stdout.split('\n').forEach(line => {
        const trimmed = line.trim();
        if (!trimmed) return;
        const match = trimmed.match(/^"([^"]+)","(\d+)"/);
        if (match) {
          const imageName = match[1];
          const pid = parseInt(match[2], 10);
          pidMap.set(pid, imageName);
        }
      });

      ports.forEach(port => {
        if (pidMap.has(port.pid)) {
          const resolved = pidMap.get(port.pid);
          port.command = resolved;
          port.process = resolved;
          port.protected = this.isProtected(resolved);
          port.killable = !port.protected;
          port.uiHint = port.protected ? 'Protected Process' : '';
        }
      });
    } catch (error) {
      console.warn('tasklist command failed:', error.message);
    }

    return ports;
  }

  parseWindowsPorts(output) {
    const lines = output.split('\n').filter(line => line.includes('LISTENING'));
    const ports = [];
    
    lines.forEach(line => {
      const parts = line.trim().split(/\s+/);
      if (parts.length >= 5) {
        const localAddress = parts[1];
        const pid = parseInt(parts[4], 10);
        
        // Extract port number
        const portMatch = localAddress.match(/:(\d+)$/);
        if (portMatch) {
          const port = parseInt(portMatch[1], 10);
          ports.push({
            port,
            pid,
            command: 'Unknown',
            process: 'Unknown', // Will be filled by tasklist
            protected: false,
            killable: true,
            uiHint: ''
          });
        }
      }
    });
    
    return ports;
  }
  
  async killProcess(pid, processName, opts = {}) {
    console.log('portManager.killProcess called with:', { pid, processName, opts });
    // Validate PID strictly to prevent command injection
    const validPid = parseValidPid(pid);
    if (!validPid) {
      console.log('Invalid PID:', pid);
      return {
        success: false,
        error: 'Invalid PID provided'
      };
    }
    
    // Check if protected
    if (processName && this.isProtected(processName) && !opts.allowProtected) {
      return {
        success: false,
        error: `Cannot kill protected process: ${processName}`,
        protected: true,
        suggestion: 'Please stop the service properly using the appropriate method.'
      };
    }
    
    const isWin = process.platform === 'win32';
    const pidStr = String(validPid);
    
    try {
      if (opts.force) {
        const [cmd, args] = isWin
          ? ['taskkill', ['/F', '/PID', pidStr]]
          : ['kill', ['-9', pidStr]];
        
        console.log('Executing force command:', cmd, args);
        const result = await execFileAsync(cmd, args);
        console.log('Command result:', result);
        
        return {
          success: true,
          message: `Process ${validPid} has been forcefully terminated`
        };
      }
      
      // Try graceful termination first
      const [termCmd, termArgs] = isWin
        ? ['taskkill', ['/PID', pidStr]]
        : ['kill', ['-15', pidStr]];
      
      console.log('Executing term command:', termCmd, termArgs);
      await execFileAsync(termCmd, termArgs);
      
      // Poll briefly to see if process exited
      for (let i = 0; i < 5; i++) {
        await new Promise(resolve => setTimeout(resolve, 200));
        const running = await this.isProcessRunning(validPid);
        if (!running) {
          return {
            success: true,
            message: `Process ${validPid} has been terminated`
          };
        }
      }
      
      // Escalate to force kill
      const [killCmd, killArgs] = isWin
        ? ['taskkill', ['/F', '/PID', pidStr]]
        : ['kill', ['-9', pidStr]];
      
      console.log('Escalating to force kill:', killCmd, killArgs);
      const result = await execFileAsync(killCmd, killArgs);
      console.log('Force kill result:', result);
      
      return {
        success: true,
        message: `Process ${validPid} has been forcefully terminated`
      };
    } catch (error) {
      console.error('Kill command failed:', error);
      const errorLower = error.message.toLowerCase();
      
      if (errorLower.includes('not permitted') || errorLower.includes('access')) {
        return {
          success: false,
          error: error.message,
          userMessage: 'Permission denied. Try running as administrator.',
          needsElevation: process.platform === 'win32'
        };
      }
      
      if (errorLower.includes('no such process') || errorLower.includes('not found')) {
        return {
          success: false,
          error: error.message,
          userMessage: 'Process already terminated or does not exist.'
        };
      }
      
      return {
        success: false,
        error: error.message,
        userMessage: 'Failed to terminate process. Please try again.'
      };
    }
  }
  
  async killProcessWithElevation(pid) {
    // Simulate elevation requirement
    return {
      success: false,
      elevationRequired: true,
      userMessage: 'Administrator privileges required to kill this process.'
    };
  }
  
  async isProcessRunning(pid) {
    const validPid = parseValidPid(pid);
    if (!validPid) {
      return false;
    }
    const pidStr = String(validPid);
    
    try {
      if (process.platform === 'win32') {
        const { stdout } = await execFileAsync('tasklist', ['/FI', `PID eq ${pidStr}`]);
        return stdout.includes(pidStr);
      } else {
        const { stdout } = await execFileAsync('ps', ['-p', pidStr]);
        return stdout.includes(pidStr);
      }
    } catch {
      return false;
    }
  }
  
  async getAllPortsWithRetry(maxAttempts = 3) {
    for (let i = 0; i < maxAttempts; i++) {
      const result = await this.getAllPorts();
      if (!result.error) {
        return { success: true, ports: result };
      }
      
      if (i < maxAttempts - 1) {
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }
    
    return { success: false, error: 'Failed after multiple attempts' };
  }
  
  async getAllPortsWithFallback() {
    const primary = await this.getAllPorts();
    if (!primary.error) {
      return { ports: primary, usedFallback: false };
    }
    
    // Try fallback command
    try {
      if (process.platform === 'darwin' || process.platform === 'linux') {
        // Fallback to netstat on Mac/Linux
        const { stdout } = await execFileAsync('netstat', ['-an'], { maxBuffer: 1024 * 1024 * 10 });
        const listenLines = stdout.split('\n').filter(line => line.includes('LISTEN')).join('\n');
        return { 
          ports: this.parseNetstatFallback(listenLines), 
          usedFallback: true 
        };
      }
      
      return { ports: [], error: 'No fallback available' };
    } catch (error) {
      return { ports: [], error: error.message };
    }
  }
  
  parseNetstatFallback(output) {
    // Simple fallback parser
    const lines = output.split('\n');
    const ports = [];
    
    lines.forEach(line => {
      const match = line.match(/:(\d+)\s/);
      if (match) {
        ports.push({
          port: parseInt(match[1]),
          pid: 0,
          process: 'Unknown'
        });
      }
    });
    
    return ports;
  }
  
  async handleCriticalError(error) {
    const fs = require('fs').promises;
    const path = require('path');
    const report = {
      timestamp: new Date().toISOString(),
      error: error.message,
      stack: error.stack,
      platform: process.platform,
      nodeVersion: process.version
    };
    
    const reportPath = path.join(__dirname, `error-report-${Date.now()}.json`);
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');
    
    return reportPath;
  }
  
  async getProcessStats(pid) {
    const validPid = parseValidPid(pid);
    if (!validPid) {
      return { cpu: '0', memory: '0 KB' };
    }
    const pidStr = String(validPid);
    
    try {
      if (process.platform === 'win32') {
        // Windows: Use wmic to get process stats
        const { stdout } = await execFileAsync('wmic', [
          'process',
          'where',
          `ProcessId=${pidStr}`,
          'get',
          'WorkingSetSize,PageFileUsage',
          '/format:csv'
        ]);
        const lines = stdout.split('\n').filter(line => line.trim() && !line.startsWith('Node'));
        
        if (lines.length > 0) {
          const parts = lines[0].split(',');
          if (parts.length >= 3) {
            const workingSet = parseInt(parts[2], 10) || 0;
            return {
              cpu: '0', // Windows doesn't easily provide CPU % via wmic
              memory: `${Math.round(workingSet / 1024 / 1024)} MB`
            };
          }
        }
      } else {
        // macOS/Linux: Use ps to get CPU and memory usage
        const { stdout } = await execFileAsync('ps', ['-p', pidStr, '-o', '%cpu,%mem,rss']);
        const lines = stdout.split('\n').filter(line => line.trim());
        
        if (lines.length > 1) {
          const stats = lines[1].trim().split(/\s+/);
          return {
            cpu: stats[0] || '0',
            memory: stats[2] ? `${Math.round(parseInt(stats[2], 10) / 1024)} MB` : '0 KB'
          };
        }
      }
    } catch (error) {
      // Process might have ended or permission denied
      console.debug(`Could not get stats for PID ${validPid}:`, error.message);
    }
    
    return { cpu: '0', memory: '0 KB' };
  }
  
  async getPortInfo(port) {
    const validPort = parseValidPort(port);
    if (!validPort) {
      return null;
    }
    
    try {
      if (process.platform === 'win32') {
        const { stdout } = await execFileAsync('netstat', ['-ano'], { maxBuffer: 1024 * 1024 * 10 });
        const portSuffix = `:${validPort}`;
        const lines = stdout.split('\n').filter(line => {
          if (!line.includes('LISTENING')) return false;
          const parts = line.trim().split(/\s+/);
          return parts.length >= 5 && parts[1].endsWith(portSuffix);
        });
        
        if (lines.length > 0) {
          const parts = lines[0].trim().split(/\s+/);
          const pid = parseValidPid(parts[parts.length - 1]);
          
          if (pid) {
            // Get process name
            try {
              const { stdout: taskList } = await execFileAsync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']);
              const taskLines = taskList.split('\n').filter(line => line.includes(`"${pid}"`));
              if (taskLines.length > 0) {
                const taskParts = taskLines[0].split(',');
                return {
                  command: taskParts[0].replace(/"/g, ''),
                  pid: pid,
                  user: 'Unknown',
                  port: validPort
                };
              }
            } catch {
              // Fallback if tasklist fails
            }
          }
          
          return {
            command: 'Unknown',
            pid: pid || 0,
            user: 'Unknown',
            port: validPort
          };
        }
      } else {
        let stdout = '';
        try {
          const result = await execFileAsync('lsof', ['-i', `:${validPort}`, '-P', '-n']);
          stdout = result.stdout || '';
        } catch (err) {
          if (err && typeof err.stdout === 'string') {
            stdout = err.stdout;
          } else {
            return null;
          }
        }
        const lines = stdout.split('\n').filter(line => line.includes('LISTEN'));
        
        if (lines.length > 0) {
          const parts = lines[0].split(/\s+/);
          if (parts.length >= 9) {
            return {
              command: parts[0],
              pid: parseInt(parts[1], 10),
              user: parts[2],
              port: validPort
            };
          }
        }
        return null; // Port not in use
      }
      
      return null; // Port not in use
    } catch (error) {
      // Port might not be in use or command failed
      return null;
    }
  }
}

// Main process handler for killing processes
const handleKillProcess = async (event, data, options = {}) => {
  const { dialog, BrowserWindow } = require('electron');
  const portManager = options.portManager || new PortManager();
  if (!options.portManager) {
    const protectedList = Array.isArray(options.protectedProcesses)
      ? options.protectedProcesses
      : (Array.isArray(data && data.protectedProcesses) ? data.protectedProcesses : null);
    if (protectedList) {
      portManager.setProtectedProcesses(protectedList);
    }
  }
  
  try {
    const result = await dialog.showMessageBox(
      BrowserWindow.getFocusedWindow(),
      {
        type: 'warning',
        title: 'Confirm Process Termination',
        message: `Are you sure you want to kill ${data.process} (PID: ${data.pid})?`,
        detail: data.port ? `This process is using port ${data.port}` : '',
        buttons: ['Cancel', 'Kill Process'],
        defaultId: 0,
        cancelId: 0,
        noLink: true
      }
    );
    
    if (result.response === 0 || result.response === -1) {
      return { cancelled: true, killed: false };
    }
    
    const killResult = await portManager.killProcess(data.pid, data.process);
    
    if (!killResult.success) {
      await dialog.showMessageBox(
        BrowserWindow.getFocusedWindow(),
        {
          type: 'error',
          title: 'Failed to Kill Process',
          message: 'Failed to kill process',
          detail: killResult.userMessage || killResult.error,
          buttons: ['OK']
        }
      );
    }
    
    return { 
      cancelled: false, 
      killed: killResult.success,
      error: killResult.error
    };
  } catch (error) {
    return {
      cancelled: false,
      killed: false,
      error: error.message
    };
  }
};

module.exports = PortManager;
module.exports.handleKillProcess = handleKillProcess;
module.exports.matchesProcessName = matchesProcessName;
module.exports.parseValidPid = parseValidPid;
module.exports.parseValidPort = parseValidPort;