// Общие данные для деморежима, интерфейса и будущего бэкенда.
                             
                
                 
 

                                  
             
                        
                  
                            
 

                              
                    
                           
 

// Strategy (Стратегия). UI использует один интерфейс для двух режимов.
                             
                                    
                                                                    
                                                                   
 

export class HttpMachineApi                       {
                   baseUrl        ;

  constructor(baseUrl        ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  start()                           {
    // Сервер создаёт процесс по актуальной схеме и выдаёт его ID.
    return this.post('/processes');
  }

  sendEvent(processId        , event        )                       {
    // ID позволяет серверу выбрать исполнителя версии этого процесса.
    return this.post('/processes/' + encodeURIComponent(processId) + '/events', { event });
  }

  reloadSchema(source        )                                     {
    // Передаём текст схемы. Сервер проверяет его и переключает новые запуски.
    return this.post('/schema', { source });
  }

          async post   (path        , data         )             {
    const response = await fetch(this.baseUrl + path, {
      method: 'POST',
      headers: data ? { 'Content-Type': 'application/json' } : undefined,
      body: data ? JSON.stringify(data) : undefined
    });

    if (!response.ok) {
      const error = await response.json().catch(() => null);
      const message = error?.message;
      throw new Error(typeof message === 'string' ? message : 'Ошибка сервера (' + response.status + ').');
    }

    return response.json();
  }
}
